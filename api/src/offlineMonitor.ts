import { ALERT_CHANNELS, AlertDeliveryError, configuredChannels, plainName, type AlertChannel } from './alertChannels.js';
import { MonitorState } from './monitorState.js';
import { connectionState, type StatusConfig } from './serverStatus.js';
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

// Контейнер працює в UTC, а читачі — в Україні, тож пояс задано явно.
// Частини збираються вручну: роздільник дати й часу залежить від версії ICU.
const KYIV_TIME = new Intl.DateTimeFormat('uk-UA', {
  timeZone: 'Europe/Kyiv',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

// null — часу немає або його не розібрати (format() на такому кидає виняток,
// і черга каналу застрягла б).
function kyivTime(iso: string | null): string | null {
  const ms = Date.parse(iso ?? '');
  if (Number.isNaN(ms)) {
    return null;
  }
  const parts = Object.fromEntries(KYIV_TIME.formatToParts(ms).map(({ type, value }) => [type, value]));
  return `${parts.day}.${parts.month}.${parts.year} ${parts.hour}:${parts.minute}`;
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
    `Останній сигнал: ${at === null ? 'ще не було' : ago === null ? at : `${at} (${ago} тому)`}`,
    ...(backup === null ? [] : [`Остання справна копія: ${backup}`]),
    'Потрібна дія: перевірити, чи ввімкнений сервер і чи є на ньому інтернет.',
  ].join('\n');
}

export function formatRecoveryMessage(server: ServerRow, channel: AlertChannel, alertedAt: string): string {
  const lines = [headline('✅', server, channel, "сервер знову на зв'язку")];
  const restored = server.online_since ?? server.last_seen_at;
  const lost = duration(Date.parse(restored ?? '') - Date.parse(alertedAt));
  const at = kyivTime(restored);
  // online_since, давніший за сповіщення, — не час цього відновлення: тоді
  // ні часу, ні тривалості не називаємо. «Понад», бо зв'язок зник ще раніше.
  if (at !== null && Date.parse(restored ?? '') > Date.parse(alertedAt)) {
    lines.push(`Сигнал відновлено: ${at}.${lost === null ? '' : ` Не було зв'язку понад ${lost}`}`);
  }
  return lines.join('\n');
}

// Перший рядок — те, що видно в push: де і що сталося. Назви закладу
// dashboard не знає, лише код.
function headline(icon: string, server: ServerRow, channel: AlertChannel, event: string): string {
  const line = `${icon} ${plainName(server.hostname, channel)} (${plainName(server.institution_code, channel)}): ${event}`;
  return channel === 'discord' ? `**${line}**` : line;
}

function isEnabled(repository: OperationsRepository, channel: AlertChannel): boolean {
  return repository.listAlertChannelSettings().get(channel)?.enabled !== false;
}

// Мітка епізоду ведеться окремо для кожного каналу й змінюється лише після
// успішної відправки: збій одного месенджера повторить наступний тик, а
// решта не отримає дубля. Тому перед відправкою база мусить приймати запис:
// інакше мітка не збереглася б і повідомлення повторювалося б щотику.
async function runChannel(
  repository: OperationsRepository,
  config: AppConfig,
  channel: AlertChannel,
  servers: ServerRow[],
  now: Date,
  monitor: MonitorState,
  announceOffline: boolean,
): Promise<void> {
  const marks = repository.listOfflineAlerts(channel);
  for (const [id, alertedAt] of marks) {
    if (!isValidMark(alertedAt, now)) {
      repository.clearOfflineAlert(channel, id);
    }
  }
  for (const { server, kind } of computeOfflineTransitions(servers, marks, now, config)) {
    if (kind === 'went-offline' && !announceOffline) {
      continue;
    }
    // Канал могли вимкнути, поки черга надсилалася.
    if (!isEnabled(repository, channel)) {
      return;
    }
    try {
      repository.assertWritable();
      if (kind === 'went-offline') {
        await monitor.deliver(channel, config.alertTargets, formatOfflineMessage(server, channel, now));
        repository.markOfflineAlerted(channel, server.id, now.toISOString());
      } else {
        await monitor.deliver(channel, config.alertTargets, formatRecoveryMessage(server, channel, marks.get(server.id)!));
        repository.clearOfflineAlert(channel, server.id);
      }
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(`offlineMonitor: alert for server ${server.id} not delivered`, err);
      // 'rejected' може стосуватися одного повідомлення. Решта причин — стан
      // месенджера чи бази: черга чекає наступного тику.
      if (!(err instanceof AlertDeliveryError) || err.reason !== 'rejected') {
        return;
      }
    }
  }
}

export async function runOfflineCheck(
  repository: OperationsRepository,
  config: AppConfig,
  now: Date,
  monitor: MonitorState = new MonitorState(),
  // false — після старту чи простою: «знову онлайн» надсилається, а нові
  // «офлайн» чекають, поки сервери озвуться.
  announceOffline = true,
): Promise<void> {
  const servers = repository.listServers();
  const active: AlertChannel[] = [];
  for (const channel of ALERT_CHANNELS) {
    if (config.alertTargets[channel] === undefined || !isEnabled(repository, channel)) {
      // Інакше після ввімкнення канал отримав би «знову онлайн» про
      // епізод, що давно минув.
      repository.clearOfflineAlerts(channel);
    } else if (monitor.sending.has(channel)) {
      // Друга черга в той самий канал надіслала б дублі.
      // eslint-disable-next-line no-console
      console.warn(`offlineMonitor: ${channel} is still sending, skipping this tick`);
    } else {
      active.push(channel);
    }
  }
  // Канали паралельно: повільний месенджер не затримує інші.
  const runs = active.map((channel) => {
    monitor.sending.add(channel);
    return runChannel(repository, config, channel, servers, now, monitor, announceOffline).finally(() => {
      monitor.sending.delete(channel);
    });
  });
  monitor.checkCompleted();
  await Promise.all(runs);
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
  if (configuredChannels(config.alertTargets).length === 0) {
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
