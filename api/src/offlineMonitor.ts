import {
  ALERT_CHANNELS,
  AlertDeliveryError,
  configuredChannels,
  isGroupDestination,
  messengerOf,
  type AlertChannel,
  type AlertTargets,
  type Destination,
} from './alertChannels.js';
import { allTargets, coverage, intoLanes, sameChat, type MessengerConfig } from './alertGroups.js';
import { kyivTime } from './kyivTime.js';
import { MonitorState } from './monitorState.js';
import { connectionState, type StatusConfig } from './serverStatus.js';
import { senderPlace } from './notificationMessage.js';
import type { OperationsRepository, ServerRow } from './repository.js';
import type { AppConfig } from './config.js';

// Pure function so the transition logic
// (who newly went offline, who just recovered) is testable without a DB
// or a network call — mirrors serverStatus.ts's connectionState() split.
export interface OfflineTransition {
  server: ServerRow;
  kind: 'went-offline' | 'recovered';
}

// «Знову онлайн» — лише за справжнім сигналом сервера після сповіщення:
// стан online дає й саме підтвердження (approved_at).
function signalledSince(server: ServerRow, since: string): boolean {
  return server.last_seen_at !== null && Date.parse(server.last_seen_at) > Date.parse(since);
}

// Мітка з майбутнього лишилася від хибного годинника: вона глушила б сервер,
// доки той час не настане.
function isValidMark(alertedAt: string | undefined, now: Date): alertedAt is string {
  return alertedAt !== undefined && Date.parse(alertedAt) <= now.getTime();
}

export function computeOfflineTransitions(
  servers: ServerRow[],
  // server.id → коли про цей епізод уже сповіщено.
  alertedAt: ReadonlyMap<string, string>,
  now: Date,
  config: StatusConfig,
): OfflineTransition[] {
  const transitions: OfflineTransition[] = [];
  for (const server of servers) {
    // Only approved servers were ever actually reporting heartbeats — a
    // still-pending enrollment isn't "offline", it's just not onboarded
    // yet, and must not trigger an alert.
    if (server.status !== 'approved') {
      continue;
    }
    const connection = connectionState(server, now, config);
    const mark = alertedAt.get(server.id);
    const alerted = isValidMark(mark, now) ? mark : undefined;
    if (connection === 'offline' && !alerted) {
      transitions.push({ server, kind: 'went-offline' });
    } else if (connection === 'online' && alerted && signalledSince(server, alerted)) {
      transitions.push({ server, kind: 'recovered' });
    }
  }
  return transitions;
}

// Лише повні хвилини; null — менше хвилини, від'ємна чи невідома тривалість.
// Від доби хвилини не показуються.
function duration(ms: number): string | null {
  const total = Math.floor(ms / 60_000);
  if (!(total > 0)) {
    return null;
  }
  const days = Math.floor(total / 1440);
  const hours = Math.floor(total / 60) % 24;
  const parts: Array<[number, string]> = [
    [days, 'дн.'],
    [hours, 'год.'],
    [days > 0 ? 0 : total % 60, 'хв.'],
  ];
  return parts
    .filter(([value]) => value > 0)
    .map(([value, unit]) => `${value} ${unit}`)
    .join(' ');
}

export function formatOfflineMessage(server: ServerRow, channel: AlertChannel, now: Date): string {
  const signal = server.last_seen_at ?? server.last_heartbeat_at;
  const at = kyivTime(signal);
  const ago = duration(now.getTime() - Date.parse(signal ?? ''));
  const backup = kyivTime(server.last_backup_ok_at);
  return [
    headline('⚠️', server, channel, "сервер не на зв'язку"),
    'Потрібна дія: перевірити, чи ввімкнений сервер і чи є на ньому інтернет.',
    `Останній сигнал: ${at === null ? 'ще не було' : ago === null ? at : `${at} (${ago} тому)`}`,
    ...(backup === null ? [] : [`Остання успішна резервна копія: ${backup}`]),
  ].join('\n');
}

export function formatRecoveryMessage(server: ServerRow, channel: AlertChannel, alertedAt: string): string {
  const lines = [headline('✅', server, channel, "сервер знову на зв'язку")];
  const restored = server.online_since ?? server.last_seen_at;
  const at = kyivTime(restored);
  // online_since, давніший за сповіщення, — не час цього відновлення: тоді
  // його не називаємо. Тривалості теж немає: доки канал не приймав
  // повідомлень, сервер міг озватися й зникнути знову.
  if (at !== null && Date.parse(restored ?? '') > Date.parse(alertedAt)) {
    lines.push(`Сигнал відновлено: ${at} (сповіщення про втрату: ${kyivTime(alertedAt)})`);
  }
  return lines.join('\n');
}

// Перший рядок — те, що видно в push: де і що сталося. Назва закладу відома
// лише для серверів, підключених за кодом; для решти — код закладу.
function headline(icon: string, server: ServerRow, channel: AlertChannel, event: string): string {
  const line = `${icon} ${senderPlace(server, channel)}: ${event}`;
  return channel === 'discord' ? `**${line}**` : line;
}

// Чи отримує канал сповіщення про зв'язок просто зараз: null — ні, інакше — про
// які сервери. Налаштування могли змінити, поки черга надсилалася.
function connectionScope(repository: OperationsRepository, channel: Destination): ((server: ServerRow) => boolean) | null {
  if (!isGroupDestination(channel)) {
    return repository.isAlertChannelEnabled(channel) ? () => true : null;
  }
  const group = repository.listAlertGroups().find(({ destination }) => destination === channel);
  if (!group?.enabled || !group.connection) {
    return null;
  }
  const covers = coverage(repository, group);
  return (server) => covers(server.institution_code);
}

// Група чекала, поки надішлють інші: сервер за цей час міг озватися.
function stillSilent(repository: OperationsRepository, server: ServerRow): boolean {
  const current = repository.getServer(server.id);
  return current?.status === 'approved' && current.last_seen_at === server.last_seen_at;
}

// Спільне для всіх каналів одного тику.
interface Check {
  repository: OperationsRepository;
  monitor: MonitorState;
  config: StatusConfig;
  targets: AlertTargets;
  servers: ServerRow[];
  now: Date;
  announceOffline: boolean;
}

// Як закінчилася черга каналу: done — до кінця; interrupted і not_started —
// скінчився час, відведений групам.
type Finish = 'done' | 'interrupted' | 'not_started';
// off — канал сповіщень про зв'язок більше не отримує; late — час скінчився.
type Step = 'next' | 'off' | 'late';

// Мітка епізоду ведеться окремо для кожного каналу й змінюється лише після
// успішної відправки: збій одного месенджера повторить наступний тик, а
// решта не отримає дубля. Тому перед відправкою база мусить приймати запис:
// інакше мітка не збереглася б і повідомлення повторювалося б щотику.
async function runChannel(
  { repository, monitor, config, targets, servers, now, announceOffline }: Check,
  channel: Destination,
  // Спільний канал і група з тим самим чатом: про що вже написав один, інший не
  // повторює, а продовжує, якщо першого вимкнуть.
  twin: Destination | undefined,
  // Коли каналу можна надсилати.
  inTurn: (channel: Destination, announce: () => Promise<Step>) => Promise<Step>,
): Promise<Finish> {
  const messenger = messengerOf(channel);
  const inScope = connectionScope(repository, channel);
  const marks = repository.listOfflineAlerts(channel);
  for (const [id, alertedAt] of marks) {
    if (!isValidMark(alertedAt, now)) {
      repository.clearOfflineAlert(channel, id);
    }
  }
  let started = false;
  for (const { server, kind } of computeOfflineTransitions(servers, marks, now, config)) {
    // «Знову онлайн» отримує кожен, кому писали про «офлайн», навіть якщо
    // сервер відтоді вийшов із відбору групи.
    if (kind === 'went-offline' && (!announceOffline || !inScope?.(server))) {
      continue;
    }
    const announce = async (): Promise<Step> => {
      started = true;
      // Канал могли вимкнути, а групу змінити, поки черга надсилалася.
      const scope = connectionScope(repository, channel);
      if (!scope) {
        return 'off';
      }
      if (kind === 'went-offline' && isGroupDestination(channel) && !(scope(server) && stillSilent(repository, server))) {
        return 'next';
      }
      // «Знову онлайн» тим часом міг надіслати в той самий чат спільний канал.
      if (kind === 'recovered' && !repository.listOfflineAlerts(channel).has(server.id)) {
        return 'next';
      }
      repository.assertWritable();
      // Пауза після 429 тримала б спільну смугу Telegram: групи дочекаються
      // наступного тику. Вебхук нікого, крім себе, не затримує.
      const retryRateLimited = messenger !== 'telegram' || !isGroupDestination(channel);
      if (kind === 'recovered') {
        await monitor.attempt(channel, targets, formatRecoveryMessage(server, messenger, marks.get(server.id)!), retryRateLimited);
        repository.clearOfflineAlert(channel, server.id);
        if (twin) {
          repository.clearOfflineAlert(twin, server.id);
        }
        return 'next';
      }
      const told = twin && repository.listOfflineAlerts(twin).get(server.id);
      // Спільний канал міг написати вже після початку цього тику.
      if (isValidMark(told, new Date(Math.max(now.getTime(), Date.now())))) {
        repository.markOfflineAlerted(channel, server.id, told);
        return 'next';
      }
      await monitor.attempt(channel, targets, formatOfflineMessage(server, messenger, now), retryRateLimited);
      repository.markOfflineAlerted(channel, server.id, now.toISOString());
      return 'next';
    };
    try {
      const step = await inTurn(channel, announce);
      if (step === 'late') {
        return started ? 'interrupted' : 'not_started';
      }
      if (step === 'off') {
        return 'done';
      }
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(`offlineMonitor: alert for server ${server.id} not delivered`, err);
      // 'rejected' може стосуватися одного повідомлення. Решта причин — стан
      // месенджера чи бази: черга чекає наступного тику. Група з негодящою
      // адресою теж не витрачає часу решти.
      if (!(err instanceof AlertDeliveryError) || err.reason !== 'rejected' || (isGroupDestination(channel) && err.wrongAddress)) {
        return 'done';
      }
    }
  }
  return 'done';
}

// Групи однієї смуги — по черзі. Спільний канал смуги пропускають уперед перед
// кожним повідомленням, тож він чекає щонайбільше на одне розпочате.
async function runGroups(
  monitor: MonitorState,
  lane: Destination,
  groups: Destination[],
  budgetMs: number,
  run: (channel: Destination, inTurn: Parameters<typeof runChannel>[3]) => Promise<Finish>,
): Promise<void> {
  const deadline = performance.now() + budgetMs;
  const inTurn = async (channel: Destination, announce: () => Promise<Step>): Promise<Step> => {
    for (;;) {
      await monitor.runs.get(lane);
      if (performance.now() >= deadline) {
        return 'late';
      }
      const step = await monitor.exclusive(channel, async (): Promise<Step | 'yield'> => {
        // Поки група чекала на свій чат, спільний канал міг почати нову чергу.
        if (monitor.runs.has(lane)) {
          return 'yield';
        }
        const message = announce();
        monitor.groupMessages.set(lane, message.catch(() => undefined));
        try {
          return await message;
        } finally {
          monitor.groupMessages.delete(lane);
        }
      });
      if (step !== 'yield') {
        return step;
      }
    }
  };
  const first = Math.max(0, groups.indexOf(monitor.nextGroup.get(lane) ?? lane));
  const order = [...groups.slice(first), ...groups.slice(0, first)];
  for (const [index, channel] of order.entries()) {
    const finish = await run(channel, inTurn);
    if (finish !== 'done') {
      // Недописане решті не заважає: до нього черга дійде по колу.
      monitor.nextGroup.set(lane, finish === 'not_started' ? channel : order[(index + 1) % order.length]);
      return;
    }
  }
  monitor.nextGroup.delete(lane);
}

export async function runOfflineCheck(
  repository: OperationsRepository,
  config: MessengerConfig & StatusConfig & Pick<AppConfig, 'offlineCheckIntervalMinutes'>,
  now: Date,
  monitor: MonitorState = new MonitorState(),
  // false — після старту чи простою: «знову онлайн» надсилається, а нові
  // «офлайн» чекають, поки сервери озвуться.
  announceOffline = true,
): Promise<void> {
  const servers = repository.listServers();
  repository.removeAlertGroupLeftovers();
  const targets = allTargets(repository, config);
  const groups = repository.listAlertGroups().map(({ destination }) => destination);
  const isActive = (channel: Destination): boolean => {
    if (targets[channel] === undefined || !connectionScope(repository, channel)) {
      // Інакше після ввімкнення канал отримав би «знову онлайн» про
      // епізод, що давно минув.
      repository.clearOfflineAlerts(channel);
      return false;
    }
    return true;
  };
  const activeShared = ALERT_CHANNELS.filter(isActive);
  const groupLanes = intoLanes(groups.filter(isActive), targets);

  const check: Check = { repository, monitor, config, targets, servers, now, announceOffline };
  const run = async (channel: Destination, inTurn: Parameters<typeof runChannel>[3]): Promise<Finish> => {
    const twin = sameChat<Destination>(channel, isGroupDestination(channel) ? ALERT_CHANNELS : groups, targets);
    try {
      return await runChannel(check, channel, twin, inTurn);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(`offlineMonitor: ${channel} check failed`, err);
      return 'done';
    }
  };
  // Черги паралельно: повільний месенджер не затримує інші.
  const runs: Array<Promise<void>> = [];
  const start = (name: string, send: () => Promise<void>): void => {
    if (monitor.runs.has(name)) {
      // Друга черга в той самий канал надіслала б дублі.
      // eslint-disable-next-line no-console
      console.warn(`offlineMonitor: ${name} is still sending, skipping this tick`);
      return;
    }
    const sending = send().finally(() => monitor.runs.delete(name));
    monitor.runs.set(name, sending);
    runs.push(sending);
  };
  for (const channel of activeShared) {
    start(channel, async () => {
      const groupMessage = monitor.groupMessages.get(channel);
      if (groupMessage) {
        await groupMessage;
      }
      await run(channel, (_channel, announce) => monitor.exclusive(channel, announce));
    });
  }
  for (const [lane, channels] of groupLanes) {
    start(`groups ${lane}`, () => runGroups(monitor, lane, channels, groupsBudgetMs(config), run));
  }
  monitor.checkCompleted();
  await Promise.all(runs);
}

// Групи закінчують до наступного тику разом із розпочатим повідомленням: інакше
// той пропустив би їх.
function groupsBudgetMs({ offlineCheckIntervalMinutes }: Pick<AppConfig, 'offlineCheckIntervalMinutes'>): number {
  const intervalMs = offlineCheckIntervalMinutes * 60_000;
  return intervalMs - Math.min(intervalMs / 2, 15_000);
}

// Агент озивається кожні 30 хв; 40 — із запасом на його запуск і мережу.
const SETTLE_MS = 40 * 60_000;

// Поки dashboard не працював (або база не приймала запис, або машину
// призупинили), сигнали серверів губилися, і їхнє мовчання нічого не
// означає. Повертає функцію тику: чи можна вже оголошувати «офлайн».
function createSettling(
  repository: OperationsRepository,
  config: AppConfig,
  intervalMs: number,
): (nowMs: number) => boolean {
  const thresholdMs = config.heartbeatExpectedIntervalMinutes * config.heartbeatMissedThreshold * 60_000;
  const settleMs = Math.min(SETTLE_MS, thresholdMs);
  // Живий сервер міг мовчати один проміжок до перерви й ще один після неї.
  // Перерва, що разом із ними не сягає порога, хибного «офлайн» не дасть.
  const shortGapMs = Math.max(thresholdMs - 2 * settleMs, 2 * intervalMs);
  const saved = repository.lastMonitorCheck();
  let lastTickMs = Date.parse(saved?.at ?? '');
  // Скільки з очікування вже минуло; null — не чекаємо. Зберігається разом
  // із часом перевірки, тож перезапуск продовжує очікування.
  let settledMs = saved?.settlingSince ? lastTickMs - Date.parse(saved.settlingSince) : null;
  return (nowMs) => {
    const gapMs = nowMs - lastTickMs;
    let nextSettledMs: number | null;
    // NaN — перевірки ще не було; від'ємна перерва — годинник перевели назад.
    if (!(gapMs >= 0 && gapMs <= shortGapMs)) {
      nextSettledMs = 0;
      // eslint-disable-next-line no-console
      console.warn(`offlineMonitor: no recent check on record, holding new offline alerts for ${settleMs / 60_000} min`);
    } else {
      // Коротка перерва очікування не починає спочатку, інакше часті
      // перезапуски чи збої запису відкладали б тривогу без кінця. Але й
      // зараховується з неї не більше двох інтервалів.
      nextSettledMs = settledMs === null ? null : settledMs + Math.min(gapMs, 2 * intervalMs);
    }
    if (nextSettledMs !== null && nextSettledMs >= settleMs) {
      nextSettledMs = null;
    }
    repository.saveMonitorCheck(
      new Date(nowMs).toISOString(),
      nextSettledMs === null ? null : new Date(nowMs - nextSettledMs).toISOString(),
    );
    lastTickMs = nowMs;
    settledMs = nextSettledMs;
    return nextSettledMs === null;
  };
}

export function scheduleOfflineMonitor(
  repository: OperationsRepository,
  config: AppConfig,
  monitor: MonitorState = new MonitorState(),
): NodeJS.Timeout {
  if (configuredChannels(config.alertTargets).length === 0 && !config.alertGroupWebhooks?.length) {
    // eslint-disable-next-line no-console
    console.warn('No messenger configured — offline alerting is disabled (see .env.example).');
  }
  const intervalMs = config.offlineCheckIntervalMinutes * 60_000;
  const canAnnounceOffline = createSettling(repository, config, intervalMs);
  const run = async (): Promise<void> => {
    const now = new Date();
    // Зберігає час перевірки, тож база без запису зупиняє тик тут: нічого не
    // надсилається, а перерва зараховується як простій.
    const announceOffline = canAnnounceOffline(now.getTime());
    await runOfflineCheck(repository, config, now, monitor, announceOffline);
  };
  const tick = (): void => {
    run().catch((err: unknown) => {
      // eslint-disable-next-line no-console
      console.error('offlineMonitor: check run failed', err);
    });
  };
  tick();
  return setInterval(tick, intervalMs);
}
