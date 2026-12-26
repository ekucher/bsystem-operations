import {
  AlertDeliveryError,
  sendAlert,
  type AlertTargets,
  type DeliveryFailure,
  type Destination,
} from './alertChannels.js';

export interface ChannelDelivery {
  lastSuccessAt: string | null;
  lastFailure: { at: string; reason: DeliveryFailure; status: number | null } | null;
}

const STALLED_AFTER_INTERVALS = 3;

// Стан монітора від запуску процесу. Навмисно в пам'яті: нова таблиця
// вимагала б міграції, після якої попередня версія не запускається.
export class MonitorState {
  private readonly deliveries = new Map<Destination, ChannelDelivery>();
  private readonly queues = new Map<Destination, Promise<unknown>>();
  // До якої миті (performance.now) месенджер просив не писати.
  private readonly pausedUntilMs = new Map<Destination, number>();
  // Монотонний час: переведення годинника не вдає зупинку монітора.
  private checkedAtMs = performance.now();
  // Черги сповіщень про зв'язок, які ще надсилаються: спільний канал — під
  // своїм ім'ям, групи смуги (laneOf) разом — під `groups <смуга>`.
  readonly runs = new Map<string, Promise<void>>();
  // Сповіщення про зв'язок, яке саме йде групі цієї смуги.
  readonly groupMessages = new Map<Destination, Promise<unknown>>();
  // З якої групи почати, якщо минулого разу на всіх не вистачило часу.
  readonly nextGroup = new Map<Destination, Destination>();

  delivery(channel: Destination): ChannelDelivery {
    return this.deliveries.get(channel) ?? { lastSuccessAt: null, lastFailure: null };
  }

  // Спільний м'ютекс каналу: монітор зв'язку, перевірна кнопка й черга
  // повідомлень закладів пишуть по одному, у порядку звернення.
  exclusive<T>(channel: Destination, task: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(channel);
    const run = previous ? previous.then(task) : task();
    const settled: Promise<void> = run.then(
      () => undefined,
      () => undefined,
    ).then(() => {
      if (this.queues.get(channel) === settled) {
        this.queues.delete(channel);
      }
    });
    this.queues.set(channel, settled);
    return run;
  }

  deliver(channel: Destination, targets: AlertTargets, message: string): Promise<void> {
    return this.exclusive(channel, () => this.attempt(channel, targets, message));
  }

  // Єдиний шлях відправки: кожна спроба лишає слід. Викликати лише з
  // exclusive().
  async attempt(channel: Destination, targets: AlertTargets, message: string, retryRateLimited = true): Promise<void> {
    const pauseMs = (this.pausedUntilMs.get(channel) ?? 0) - performance.now();
    if (pauseMs > 0) {
      throw new AlertDeliveryError(channel, 'rate_limited', 429, pauseMs);
    }
    try {
      await sendAlert(channel, targets, message, retryRateLimited);
      this.deliveries.set(channel, { ...this.delivery(channel), lastSuccessAt: new Date().toISOString() });
    } catch (err) {
      if (err instanceof AlertDeliveryError) {
        if (err.retryAfterMs !== undefined) {
          this.pausedUntilMs.set(channel, performance.now() + err.retryAfterMs);
        }
        this.deliveries.set(channel, {
          ...this.delivery(channel),
          lastFailure: { at: new Date().toISOString(), reason: err.reason, status: err.status ?? null },
        });
      }
      throw err;
    }
  }

  // Стан серверів прочитано й оцінено. Відправки сюди не входять, тож
  // повільний месенджер не робить dashboard «неготовим».
  checkCompleted(): void {
    this.checkedAtMs = performance.now();
  }

  isStalled(intervalMs: number): boolean {
    return performance.now() - this.checkedAtMs > STALLED_AFTER_INTERVALS * intervalMs;
  }
}
