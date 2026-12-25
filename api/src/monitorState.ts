import { AlertDeliveryError, sendAlert, type AlertChannel, type AlertTargets, type DeliveryFailure } from './alertChannels.js';

export interface ChannelDelivery {
  lastSuccessAt: string | null;
  lastFailure: { at: string; reason: DeliveryFailure; status: number | null } | null;
}

const STALLED_AFTER_INTERVALS = 3;

// Стан монітора від запуску процесу. Навмисно в пам'яті: нова таблиця
// вимагала б міграції, після якої попередня версія не запускається.
export class MonitorState {
  private readonly deliveries = new Map<AlertChannel, ChannelDelivery>();
  // Монотонний час: переведення годинника не вдає зупинку монітора.
  private checkedAtMs = performance.now();
  // Канали, черга яких ще надсилається.
  readonly sending = new Set<AlertChannel>();

  delivery(channel: AlertChannel): ChannelDelivery {
    return this.deliveries.get(channel) ?? { lastSuccessAt: null, lastFailure: null };
  }

  // Єдиний шлях відправки: і монітор, і перевірна кнопка лишають слід.
  async deliver(channel: AlertChannel, targets: AlertTargets, message: string): Promise<void> {
    try {
      await sendAlert(channel, targets, message);
      this.deliveries.set(channel, { ...this.delivery(channel), lastSuccessAt: new Date().toISOString() });
    } catch (err) {
      if (err instanceof AlertDeliveryError) {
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
