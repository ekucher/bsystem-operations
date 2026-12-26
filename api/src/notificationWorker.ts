import { AlertDeliveryError, isGroupDestination, type AlertTargets, type Destination } from './alertChannels.js';
import { allTargets, targetNames, type MessengerConfig } from './alertGroups.js';
import type { MonitorState } from './monitorState.js';
import { formatDigest, formatNotification } from './notificationMessage.js';
import { GIVE_UP_MS, PACE_MS, type Failure, type Job, type NotificationStore } from './notificationStore.js';
import type { OperationsRepository } from './repository.js';

const TICK_MS = 1_000;
const MIN_BACKOFF_MS = 30_000;
const MAX_BACKOFF_MS = 30 * 60_000;
// База чи код відмовили: щосекундна спроба лише залила б журнал.
const BROKEN_HOLD_MS = 60_000;

const backoff = (failures: number): number => Math.min(MIN_BACKOFF_MS * 2 ** Math.min(failures, 10), MAX_BACKOFF_MS);

// Месенджеру не сподобалося саме це повідомлення; решта відмов стосується
// каналу загалом (адреса, доступ, збій), тож він чекає цілком.
const isAboutMessage = (err: AlertDeliveryError): boolean =>
  err.reason === 'rejected' && (err.status === 400 || err.status === 413);

// Доставляє повідомлення закладів: у кожен канал по одному, не частіше ніж
// раз на PACE_MS, «щонайменше раз». Стан черги — лише в базі; у пам'яті
// тільки черговість серверів і лічильник відмов поспіль, втратити які не
// страшно.
export class NotificationWorker {
  private readonly servedAt = new Map<string, number>();
  private readonly failuresInRow = new Map<Destination, number>();
  private readonly holdUntilMs = new Map<Destination, number>();
  private readonly running = new Map<Destination, Promise<void>>();
  private groupsHoldUntilMs = 0;
  private turn = 0;
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly store: NotificationStore,
    private readonly repository: OperationsRepository,
    private readonly config: MessengerConfig,
    private readonly monitor: MonitorState,
  ) {}

  start(): void {
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.tick();
  }

  // Нових відправок не буде; повернений Promise чекає на розпочаті, щоб їх
  // результат ще потрапив у базу.
  async stop(): Promise<void> {
    clearInterval(this.timer);
    await Promise.all(this.running.values());
  }

  tick(): void {
    for (const channel of targetNames(this.targets())) {
      if (
        this.running.has(channel) ||
        performance.now() < (this.holdUntilMs.get(channel) ?? 0)
      ) {
        continue;
      }
      const run = this.step(channel)
        .catch((err: unknown) => {
          this.holdUntilMs.set(channel, performance.now() + BROKEN_HOLD_MS);
          // eslint-disable-next-line no-console
          console.error(`notifications: ${channel} queue failed, retrying in ${BROKEN_HOLD_MS / 1000}s`, err);
        })
        .finally(() => this.running.delete(channel));
      this.running.set(channel, run);
    }
  }

  // Групи читаються з бази щотику. Її збій не має зупинити ні процес, ні
  // спільні канали.
  private targets(): AlertTargets {
    if (performance.now() >= this.groupsHoldUntilMs) {
      try {
        return allTargets(this.repository, this.config);
      } catch (err) {
        this.groupsHoldUntilMs = performance.now() + BROKEN_HOLD_MS;
        // eslint-disable-next-line no-console
        console.error(`notifications: groups not read, retrying in ${BROKEN_HOLD_MS / 1000}s`, err);
      }
    }
    return this.config.alertTargets;
  }

  // Щонайбільше одна відправка в канал.
  async step(channel: Destination): Promise<void> {
    if (!this.store.hasPending(channel)) {
      return;
    }
    if (!this.repository.isAlertChannelEnabled(channel)) {
      this.store.skipPending(channel, 'channel_off', new Date());
      return;
    }
    await this.monitor.exclusive(channel, async () => {
      // Після очікування: групу могли видалити чи змінити.
      const targets = isGroupDestination(channel) ? allTargets(this.repository, this.config) : this.config.alertTargets;
      if (targets[channel] === undefined) {
        return;
      }
      const startedAt = new Date();
      const job = this.store.claim(channel, startedAt, (serverId) => this.servedAt.get(`${channel} ${serverId}`) ?? 0);
      if (job === null) {
        return;
      }
      this.servedAt.set(`${channel} ${job.serverId}`, (this.turn += 1));
      const text =
        job.content.kind === 'message'
          ? formatNotification(job.content.message, channel, startedAt)
          : formatDigest(job.content.sender, job.content.items, channel);
      try {
        await this.monitor.attempt(channel, targets, text, false);
      } catch (err) {
        if (!(err instanceof AlertDeliveryError)) {
          throw err;
        }
        this.recordFailure(job, err);
        return;
      }
      this.failuresInRow.delete(channel);
      this.store.succeed(job, startedAt.getTime(), new Date());
    });
  }

  private recordFailure(job: Job, err: AlertDeliveryError): void {
    const now = new Date();
    const inRow = this.failuresInRow.get(job.channel) ?? 0;
    let pauseMs = PACE_MS;
    if (isAboutMessage(err)) {
      this.failuresInRow.delete(job.channel);
    } else {
      this.failuresInRow.set(job.channel, inRow + 1);
      pauseMs = Math.min(err.retryAfterMs ?? backoff(inRow), GIVE_UP_MS);
    }
    const failure: Failure = {
      reason: err.reason,
      httpStatus: err.status ?? null,
      // 429 — не вина повідомлення: воно перше, щойно канал відпустить.
      retryAt: now.getTime() + (err.reason === 'rate_limited' ? pauseMs : backoff(job.attempts)),
      channelAt: now.getTime() + Math.max(pauseMs, PACE_MS),
    };
    const final = this.store.fail(job, failure, now);
    // eslint-disable-next-line no-console
    console[final ? 'error' : 'warn'](
      `notifications: delivery ${job.deliveryIds[0]} of server ${job.serverId} ${final ? 'given up' : 'not delivered'}: ${err.message}`,
    );
  }
}
