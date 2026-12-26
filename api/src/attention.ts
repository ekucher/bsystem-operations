import { describeProblems, plural, rawStages, stageProblem, toLoosePayload } from './eventText.js';
import { shortKyivTime } from './kyivTime.js';
import type { AcknowledgementView, AttentionReason, CopyState, Group, ServiceState } from './monitorViews.js';
import { isFailedCopy, summarizeBackup } from './nightSummary.js';
import type { LatestCategoryStatus } from './serverStatus.js';

// Єдине місце, де вирішується, що потребує уваги. Правила перенесено з
// ui/src/problems.ts (монітор 1.0) з тими самими очікуваннями тестів.
export interface AttentionInput {
  status: string;
  approved_at: string | null;
  last_seen_at: string | null;
  // Остання перевірена локальна копія.
  last_backup_ok_at: string | null;
  key_issue_until: string | null;
  server_profile?: string | null;
  connection?: string;
  isOnline: boolean;
  backupOverdue: boolean;
  services: { items: unknown[]; reportedAt: string } | null;
  latestByCategory: Partial<Record<string, LatestCategoryStatus>>;
  failedNightsInRow?: number;
  // Частин копії стало менше, ніж було звично.
  fewerParts?: { since: string; now: number; was: number } | null;
}

const NAMES = {
  backup: 'Резервна копія',
  maintenance: 'Обслуговування',
  health: 'Перевірка стану',
  bazaSync: 'Синхронізація BAZA',
} as const;
type StateKey = keyof typeof NAMES;

export function serviceState(service: { status?: unknown; startMode?: unknown }): ServiceState {
  if (service.status === 'running') {
    return 'running';
  }
  if (service.status !== 'stopped') {
    return 'unknown';
  }
  return service.startMode === 'Disabled' ? 'disabled' : 'stopped';
}

// Disabled — так адміністратор позначає службу, яка працювати не має. Без
// типу запуску тривоги немає, лише попередження: причина невідома.
function serviceReasons(services: AttentionInput['services']): AttentionReason[] {
  return (services?.items ?? []).flatMap((raw): AttentionReason[] => {
    const service = (raw ?? {}) as { name?: unknown; status?: unknown; startMode?: unknown };
    const state = serviceState(service);
    if (typeof service.name !== 'string' || state === 'running' || state === 'disabled') {
      return [];
    }
    const known = state === 'stopped' && !!service.startMode;
    const text = known ? 'зупинена' : state === 'stopped' ? 'зупинена, тип запуску невідомий' : 'невідомо';
    return [
      {
        key: `service:${service.name}`,
        level: known ? 'critical' : 'warning',
        text: `Служба ${service.name}: ${text}`,
        at: services!.reportedAt,
      },
    ];
  });
}

const summary = (name: string, problems: string[]): string =>
  `${name}: ${problems[0]}${problems.length > 1 ? ` (і ще ${problems.length - 1})` : ''}`;

function backupReasons(entry: LatestCategoryStatus, failedNights: number): AttentionReason[] {
  const { severity, payload, occurredAt: at } = entry;
  const run = summarizeBackup({ stream: 'backup', severity, payload, at });
  if (run?.outcome === 'local_only') {
    const kept = (state: CopyState): boolean => state === 'ok' || state === 'warning';
    const reasons: AttentionReason[] = [];
    if (run.sftp === 'failed') {
      const text = kept(run.smb) ? 'SFTP не прийняв копію, у мережевій папці вона є' : 'Копія лише на сервері: SFTP її не прийняв';
      reasons.push({ key: 'offsite:sftp', level: 'critical', text, at });
    }
    if (run.smb === 'failed') {
      const text = kept(run.sftp)
        ? 'Мережева папка не прийняла копію, на SFTP вона є'
        : 'Копія лише на сервері: мережева папка її не прийняла';
      reasons.push({ key: 'offsite:smb', level: 'critical', text, at });
    }
    return reasons;
  }
  const problems = describeProblems(payload);
  const level = severity === 'WARNING' ? 'warning' : 'critical';
  if (isFailedCopy(run?.outcome) && failedNights >= 2) {
    return [{ key: 'backup:failed', level, text: summary(`${plural(failedNights, 'ніч', 'ночі', 'ночей')} поспіль без копії`, problems), at }];
  }
  return [{ key: isFailedCopy(run?.outcome) ? 'backup:failed' : 'backup:last', level, text: summary(NAMES.backup, problems), at }];
}

// Перевірка стану збирає різні проблеми в одну подію; ключ на кожен етап
// потрібен, щоб нова не сховалася за вже взятою в роботу.
function healthReasons(entry: LatestCategoryStatus, serviceIsCritical: boolean): AttentionReason[] {
  const { severity, payload, occurredAt: at } = entry;
  const level = severity === 'WARNING' ? 'warning' : 'critical';
  const failed = (rawStages(toLoosePayload(payload).details) ?? []).filter((stage) => stage.status === 'error');
  if (level === 'warning' || failed.length === 0) {
    return [{ key: 'health:last', level, text: summary(NAMES.health, describeProblems(payload)), at }];
  }
  return failed
    // Ту саму проблему вже названо поіменно.
    .filter((stage) => !(serviceIsCritical && stage.name === 'Керовані служби'))
    .map((stage) => ({ key: `health:${stage.name}`, level, text: `${NAMES.health}: ${stageProblem(stage)}`, at }));
}

const HOUR_MS = 3_600_000;
// Скільки годин дані ще вважаються свіжими. BAZA тут немає: синхронізацію
// можна вимкнути.
export const HEALTH_STALE_HOURS = 26;
const MAINTENANCE_STALE_HOURS = 50;
const WORKING_HOURS_STALE_HOURS = 80;
export const staleAfterHours = (profile: string | null | undefined, hours: number): number =>
  profile === 'working-hours' ? WORKING_HOURS_STALE_HOURS : hours;

// Лише для сервера, який зараз на зв'язку й підключений довше за поріг:
// мовчання пояснює «Немає зв'язку», а новий сервер ще не мав коли звітувати.
function staleReasons(server: AttentionInput, now: Date): AttentionReason[] {
  if (!server.isOnline || !server.approved_at) {
    return [];
  }
  const older = (iso: string, hours: number): boolean => now.getTime() - Date.parse(iso) > hours * HOUR_MS;
  const reasons: AttentionReason[] = [];
  for (const [key, hours] of [['health', HEALTH_STALE_HOURS], ['maintenance', MAINTENANCE_STALE_HOURS]] as const) {
    const limit = staleAfterHours(server.server_profile, hours);
    if (!older(server.approved_at, limit)) {
      continue;
    }
    const entry = server.latestByCategory[key];
    if (!entry) {
      reasons.push({ key: `stale:${key}`, level: 'warning', text: `${NAMES[key]}: ще не надходило`, at: null });
    } else if (older(entry.occurredAt, limit)) {
      reasons.push({
        key: `stale:${key}`,
        level: 'warning',
        text: `${NAMES[key]}: немає свіжих даних з ${shortKyivTime(entry.occurredAt, now)}`,
        at: entry.occurredAt,
      });
    }
  }
  return reasons;
}

export function attentionReasons(server: AttentionInput, now: Date = new Date()): AttentionReason[] {
  if (server.status === 'pending') {
    return [{ key: 'pending', level: 'warning', text: 'Очікує підтвердження адміністратора', at: null }];
  }
  if (server.status !== 'approved') {
    return [];
  }
  const reasons: AttentionReason[] = [];
  const time = (iso: string): string => shortKyivTime(iso, now);
  if (!server.isOnline && server.connection !== 'off-hours') {
    reasons.push({
      key: 'offline',
      level: 'critical',
      text: server.last_seen_at ? `Немає зв'язку з ${time(server.last_seen_at)}` : "Агент ще жодного разу не вийшов на зв'язок",
      at: server.last_seen_at,
    });
  } else if (!server.last_seen_at && !server.key_issue_until) {
    reasons.push({ key: 'first-signal', level: 'warning', text: 'Підтверджено, чекаємо на перший сигнал агента', at: null });
  }
  if (server.key_issue_until) {
    const until = server.key_issue_until;
    reasons.push(
      Date.parse(until) > now.getTime()
        ? { key: 'key:waiting', level: 'warning', text: `Чекаємо, поки агент забере ключ (до ${time(until)})`, at: until }
        : { key: 'key:expired', level: 'critical', text: 'Агент не забрав ключ вчасно: перевидайте ключ', at: until },
    );
  }
  if (server.backupOverdue) {
    const at = server.last_backup_ok_at;
    reasons.push({
      key: 'backup:overdue',
      level: 'critical',
      text: at ? `Копію прострочено: остання успішна ${time(at)}` : 'Копію прострочено: жодної успішної ще не було',
      at,
    });
  }
  const services = serviceReasons(server.services);
  reasons.push(...services);
  const problem = (key: StateKey): LatestCategoryStatus | null => {
    const entry = server.latestByCategory[key];
    return entry && entry.severity !== 'SUCCESS' ? entry : null;
  };
  const backup = problem('backup');
  if (backup) {
    reasons.push(...backupReasons(backup, server.failedNightsInRow ?? 0));
  }
  const maintenance = problem('maintenance');
  if (maintenance) {
    reasons.push(lastRunReason('maintenance:last', NAMES.maintenance, maintenance));
  }
  const health = problem('health');
  if (health) {
    reasons.push(...healthReasons(health, services.some(({ level }) => level === 'critical')));
  }
  const baza = problem('bazaSync');
  if (baza) {
    reasons.push(lastRunReason('baza:last', NAMES.bazaSync, baza));
  }
  if (server.fewerParts) {
    const { since, now: parts, was } = server.fewerParts;
    reasons.push({
      key: 'parts:less',
      level: 'warning',
      text: `З ${since.slice(8, 10)}.${since.slice(5, 7)} копіюється ${plural(parts, 'частина', 'частини', 'частин')}, було ${was}`,
      at: null,
    });
  }
  reasons.push(...staleReasons(server, now));
  return reasons.sort((a, b) => Number(b.level === 'critical') - Number(a.level === 'critical'));
}

const lastRunReason = (key: string, name: string, entry: LatestCategoryStatus): AttentionReason => ({
  key,
  level: entry.severity === 'WARNING' ? 'warning' : 'critical',
  text: summary(name, describeProblems(entry.payload)),
  at: entry.occurredAt,
});

export const criticalKeys = (attention: AttentionReason[]): string[] =>
  attention.filter(({ level }) => level === 'critical').map(({ key }) => key);

export function groupOf(status: string, attention: AttentionReason[]): Group {
  if (status === 'revoked') {
    return 'revoked';
  }
  return criticalKeys(attention).length > 0 ? 'action' : attention.length > 0 ? 'review' : 'ok';
}

// Критичні — першими (більше причин — вище), далі попередження й нові
// сервери, далі справні; відкликані — в самому кінці.
export function compareByAttention<T extends { status: string; hostname: string; attention: AttentionReason[] }>(a: T, b: T): number {
  const rank = ({ status, attention }: T): number =>
    status === 'revoked' ? -1 : attention.reduce((sum, { level }) => sum + (level === 'critical' ? 100 : 1), 0);
  return rank(b) - rank(a) || a.hostname.localeCompare(b.hostname, 'uk');
}

// Планові роботи пояснюють лише мовчання сервера.
const PLANNED_KEYS = ['offline', 'backup:overdue'];

export function acknowledgementState(
  ack: { kind: 'work' | 'planned'; until: string; problemKeys: string[] },
  attention: AttentionReason[],
  now: Date,
): Pick<AcknowledgementView, 'active' | 'inactiveReason' | 'newProblemKeys'> {
  const critical = criticalKeys(attention).filter((key) => ack.kind !== 'planned' || !PLANNED_KEYS.includes(key));
  const newProblemKeys = critical.filter((key) => !ack.problemKeys.includes(key));
  const inactiveReason =
    Date.parse(ack.until) <= now.getTime()
      ? 'expired'
      : newProblemKeys.length > 0
        ? 'new_problem'
        : ack.kind === 'work' && critical.length === 0
          ? 'resolved'
          : null;
  return { active: inactiveReason === null, inactiveReason, newProblemKeys };
}
