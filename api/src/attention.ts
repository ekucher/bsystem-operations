import { isStopped, partsOf, type BazaPart } from './bazaCloud.js';
import {
  CHECK_SERVICES,
  CHECK_SFTP,
  CHECK_SMB,
  lowerFirst,
  plural,
  problemCauses,
  rawStages,
  stageCause,
  toLoosePayload,
  type ProblemCause,
  isInterruptedRepair,
} from './eventText.js';
import { shortKyivTime } from './kyivTime.js';
import type { AcknowledgementView, AttentionReason, CopyState, Group, RunOutcome, ServiceState } from './monitorViews.js';
import { isFailedCopy, isOffsiteCopyStage, streamOutcome, summarizeBackup } from './nightSummary.js';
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
  // Новіша за latestByCategory.backup подія, форми якої монітор не знає.
  unrecognizedBackup?: LatestCategoryStatus | null;
  failedNightsInRow?: number;
  // Частин копії стало менше, ніж було звично.
  fewerParts?: { since: string; now: number; was: number } | null;
  // Дві останні перевірки стану поспіль лишили в журналі більше попереджень,
  // ніж звично.
  growingLog?: { passed: number; now: number; usual: number } | null;
  // Чи передано частину BAZA в хмару повністю пізніше за вказаний час.
  bazaSentAfter?: (part: BazaPart, at: string, stopped: boolean) => boolean;
}

const NAMES = {
  backup: 'Резервна копія',
  maintenance: 'Обслуговування',
  health: 'Перевірка стану',
  bazaSync: 'Синхронізація BAZA',
} as const;
export type StateKey = keyof typeof NAMES;

const outcomeOf = (key: StateKey, { severity, payload }: LatestCategoryStatus): RunOutcome =>
  streamOutcome(key === 'bazaSync' ? 'baza_sync' : key, severity, payload);

// Скільки попередніх перевірок стану показують, що звично: по шість на добу —
// близько 17 діб.
export const USUAL_LOG_CHECKS = 100;

// logged — записи в журналі останніх перевірок, найновіша перша. Одна перевірка
// з більшим числом ще нічого не каже, дві поспіль — причина глянути. Звичне —
// нижня медіана: поодинока чиста перевірка його не змінює, а нову постійну
// причину видно, доки вона не займе більшість, тобто близько 8 діб. Змісту
// записів Toolkit не надсилає.
export function healthLog(logged: number[]): { usual: number | null; growing: boolean } {
  const [last, previous, ...before] = logged;
  const usual = before.length > 0 ? before.sort((a, b) => a - b)[(before.length - 1) >> 1] : null;
  return { usual, growing: usual !== null && last > usual && previous > usual };
}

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
        action: CHECK_SERVICES,
        at: services!.reportedAt,
      },
    ];
  });
}

// Причина, що сама називає резервну копію чи синхронізацію BAZA, назви не потребує.
const NAMES_ITSELF = /резервн\S+ копі|синхроніз\S+ BAZA|BAZA (WWW )?на сервері/i;
const summary = (name: string, [first, ...rest]: ProblemCause[]): string =>
  `${NAMES_ITSELF.test(first.text) && /^(Резервн|Синхроніз)/.test(name) ? first.text : `${name}: ${lowerFirst(first.text)}`}${rest.length > 0 ? ` (і ще ${rest.length})` : ''}`;

const explained = (causes: ProblemCause[]): Pick<AttentionReason, 'meaning' | 'action' | 'tech'> => {
  const [{ meaning, action }] = causes;
  const tech = causes.map((cause) => cause.tech).filter(Boolean).join('; ');
  return { ...(meaning && { meaning }), ...(action && { action }), ...(tech && { tech }) };
};

// Окремий рядок і ключ на кожну причину: нова не має ховатися за вже взятою
// в роботу. headline стоїть перед першою.
function causeReasons(prefix: string, name: string, entry: LatestCategoryStatus, causes: ProblemCause[], headline = name): AttentionReason[] {
  const byCode = new Map<string, ProblemCause[]>();
  for (const cause of causes) {
    byCode.set(cause.code, [...(byCode.get(cause.code) ?? []), cause]);
  }
  return [...byCode].map(([code, same], i) => ({
    key: `${prefix}:${code}`,
    level: 'critical',
    text: summary(i === 0 ? headline : name, same),
    ...explained(same),
    at: entry.occurredAt,
  }));
}

function warningReason(prefix: string, name: string, entry: LatestCategoryStatus, causes: ProblemCause[]): AttentionReason {
  return { key: `${prefix}:last`, level: causes.some(isInterruptedRepair) ? 'critical' : 'warning', text: summary(name, causes), ...explained(causes), at: entry.occurredAt };
}

function backupReasons({ entry, causes, isOpen }: OpenProblem, failedNights: number): AttentionReason[] {
  const { severity, payload, occurredAt: at } = entry;
  const run = summarizeBackup({ stream: 'backup', severity, payload, at });
  if (run?.outcome === 'local_only') {
    const kept = (state: CopyState): boolean => state === 'ok' || state === 'warning';
    const reasons: AttentionReason[] = [];
    const { details } = toLoosePayload(payload);
    const { exitCode } = details;
    const failedStages = (rawStages(details) ?? []).filter(({ status: result }) => result === 'error');
    const placeTech = (place: 'SFTP' | 'SMB'): Pick<AttentionReason, 'tech'> => {
      const stage = failedStages.find(({ name }) => isOffsiteCopyStage(name) && name.startsWith('SFTP') === (place === 'SFTP'));
      return stage ? { tech: stageCause(stage, exitCode).tech } : {};
    };
    if (run.sftp === 'failed') {
      const text = kept(run.smb) ? 'Хмара не прийняла копію, у мережевій папці вона є' : 'Копія лише на сервері: хмара її не прийняла';
      reasons.push({ key: 'offsite:sftp', level: 'critical', text, action: CHECK_SFTP, ...placeTech('SFTP'), at });
    }
    if (run.smb === 'failed') {
      const text = kept(run.sftp)
        ? 'Мережева папка не прийняла копію, у хмарі вона є'
        : 'Копія лише на сервері: мережева папка її не прийняла';
      reasons.push({ key: 'offsite:smb', level: 'critical', text, action: CHECK_SMB, ...placeTech('SMB'), at });
    }
    // Решта помилок того самого прогону.
    const others = failedStages.filter(({ name }) => !isOffsiteCopyStage(name)).map((stage) => stageCause(stage, exitCode)).filter(isOpen);
    return [...reasons, ...causeReasons('backup', NAMES.backup, entry, others)];
  }
  // Невдала копія критична, навіть якщо подію позначено лише попередженням.
  const failed = isFailedCopy(run?.outcome);
  if (severity === 'WARNING' && !failed) {
    return [warningReason('backup', NAMES.backup, entry, causes)];
  }
  const headline = failed && failedNights >= 2 ? `${plural(failedNights, 'ніч', 'ночі', 'ночей')} поспіль без копії` : NAMES.backup;
  return causeReasons(failed ? 'backup:failed' : 'backup', NAMES.backup, entry, causes, headline);
}

const streamReasons = (prefix: string, name: string, { entry, causes }: OpenProblem): AttentionReason[] =>
  entry.severity === 'WARNING' ? [warningReason(prefix, name, entry, causes)] : causeReasons(prefix, name, entry, causes);

// null — останній прогін потоку проблеми не має.
function problemOf(key: StateKey, entry: LatestCategoryStatus | undefined): LatestCategoryStatus | null {
  if (!entry || (entry.severity !== 'SUCCESS' && outcomeOf(key, entry) !== 'ok')) {
    return entry ?? null;
  }
  // Копії немає, хоч подію й названо успішною.
  if (key === 'backup' && isFailedCopy(summarizeBackup({ stream: 'backup', severity: entry.severity, payload: entry.payload, at: entry.occurredAt })?.outcome)) {
    return entry;
  }
  // Успіх із помилковим етапом.
  return key !== 'backup' && outcomeOf(key, entry) === 'warning' ? { ...entry, severity: 'WARNING' } : null;
}

export interface OpenProblem {
  entry: LatestCategoryStatus;
  causes: ProblemCause[];
  isOpen: (cause: ProblemCause) => boolean;
}

// Коди завершення, які дає сам лише збій BAZA: решта каже ще про щось.
const BAZA_EXIT_CODES = [undefined, 0, 10, 50, 70];

// Проблема останнього прогону без причин, які вже минули: збій передачі BAZA в
// хмару закриває пізніша повна передача тієї самої частини.
export function openProblem(key: StateKey, server: Pick<AttentionInput, 'latestByCategory' | 'bazaSentAfter'>): OpenProblem | null {
  const entry = problemOf(key, server.latestByCategory[key]);
  if (!entry) {
    return null;
  }
  const isOpen = (cause: ProblemCause): boolean => {
    const parts = partsOf(cause, key === 'bazaSync');
    return parts.length === 0 || !parts.every((part) => server.bazaSentAfter?.(part, entry.occurredAt, isStopped(cause)));
  };
  const all = problemCauses(entry.payload);
  const causes = all.filter(isOpen);
  if (causes.length > 0) {
    return { entry, causes, isOpen };
  }
  const { details } = toLoosePayload(entry.payload);
  const failed = key === 'backup' && isFailedCopy(summarizeBackup({ stream: 'backup', severity: entry.severity, payload: entry.payload, at: entry.occurredAt })?.outcome);
  if (failed || !(BAZA_EXIT_CODES as unknown[]).includes(details.exitCode)) {
    return { entry, causes: all, isOpen: () => true };
  }
  // За збоєм BAZA могли ховатися зауваження решти кроків.
  const warnings = (rawStages(details) ?? []).filter(({ status }) => status === 'warning').map((stage) => stageCause(stage, details.exitCode)).filter(isOpen);
  return warnings.length > 0 ? { entry: { ...entry, severity: 'WARNING' }, causes: warnings, isOpen } : null;
}

const HOUR_MS = 3_600_000;
// Скільки годин дані ще вважаються свіжими. BAZA тут немає: синхронізацію
// можна вимкнути.
export const HEALTH_STALE_HOURS = 26;
export const MAINTENANCE_STALE_HOURS = 50;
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
      text: server.last_seen_at ? `Немає зв'язку з ${time(server.last_seen_at)}` : "Сервер ще жодного разу не вийшов на зв'язок",
      at: server.last_seen_at,
    });
  } else if (!server.last_seen_at && !server.key_issue_until) {
    reasons.push({ key: 'first-signal', level: 'warning', text: 'Сервер підтверджено, чекаємо від нього першого сигналу', at: null });
  }
  if (server.key_issue_until) {
    const until = server.key_issue_until;
    reasons.push(
      Date.parse(until) > now.getTime()
        ? { key: 'key:waiting', level: 'warning', text: `Сервер ще не отримав новий ключ. Він забере його сам до ${time(until)}, робити нічого не треба`, at: until }
        : { key: 'key:expired', level: 'critical', text: 'Сервер вчасно не забрав новий ключ: перевидайте ключ', at: until },
    );
  }
  if (server.backupOverdue) {
    const at = server.last_backup_ok_at;
    reasons.push({
      key: at ? 'backup:overdue' : 'backup:first',
      level: 'critical',
      text: at ? `Копію прострочено: остання успішна ${time(at)}` : 'Копію прострочено: жодної успішної ще не було',
      at,
    });
  } else if (!server.last_backup_ok_at && server.last_seen_at) {
    // Без жодної копії сервер не буває справним.
    reasons.push({ key: 'backup:first', level: 'warning', text: 'Чекаємо першої резервної копії', at: null });
  }
  const services = serviceReasons(server.services);
  reasons.push(...services);
  const problem = (key: StateKey): OpenProblem | null => openProblem(key, server);
  const backup = problem('backup');
  if (backup) {
    reasons.push(...backupReasons(backup, server.failedNightsInRow ?? 0));
  }
  if (server.unrecognizedBackup) {
    reasons.push(...unrecognizedReasons(server.unrecognizedBackup));
  }
  const maintenance = problem('maintenance');
  if (maintenance) {
    reasons.push(...streamReasons('maintenance', NAMES.maintenance, maintenance));
  }
  const health = problem('health');
  if (health) {
    // Зупинену службу вже названо поіменно.
    const named = services.some(({ level }) => level === 'critical');
    reasons.push(...streamReasons('health', NAMES.health, health).filter(({ key }) => !(named && key === 'health:Керовані служби')));
  }
  if (server.growingLog) {
    const { passed, now: logged, usual } = server.growingLog;
    reasons.push({
      key: 'health:log',
      level: 'warning',
      text: `У журналі сервера стало більше попереджень: ${logged}, ${usual === 0 ? 'зазвичай їх немає' : `зазвичай ${usual}`}`,
      meaning: `Усі ${plural(passed, 'перевірку', 'перевірки', 'перевірок')} пройдено. Що саме записано, Монітор не знає.`,
      action: 'Сьогодні перегляньте на сервері останній журнал перевірки стану.',
      at: server.latestByCategory.health?.occurredAt ?? null,
    });
  }
  const baza = problem('bazaSync');
  if (baza) {
    reasons.push(...streamReasons('baza', NAMES.bazaSync, baza));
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

// Подія копіювання, з якої результату не видно: збій вона не скасовує.
function unrecognizedReasons(entry: LatestCategoryStatus): AttentionReason[] {
  return entry.severity === 'ERROR' || entry.severity === 'CRITICAL'
    ? causeReasons('backup', NAMES.backup, entry, problemCauses(entry.payload))
    : [
        {
          key: 'backup:unrecognized',
          level: 'warning',
          text: `${NAMES.backup}: незрозумілий звіт сервера, результат невідомий`,
          at: entry.occurredAt,
        },
      ];
}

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
const PLANNED_KEYS = ['offline', 'backup:overdue', 'backup:first'];

export interface AcknowledgementRow {
  kind: 'work' | 'planned';
  until: string;
  // Проблеми, що ще тривають, відколи їх узяли в роботу. Та, що зникла,
  // звідси вибуває назавжди: її повернення — нова проблема.
  openKeys: string[];
  closedAt: string | null;
}

export function acknowledgementState(
  ack: AcknowledgementRow,
  attention: AttentionReason[],
  now: Date,
): Pick<AcknowledgementView, 'active' | 'inactiveReason' | 'newProblemKeys'> {
  const critical = criticalKeys(attention).filter((key) => ack.kind !== 'planned' || !PLANNED_KEYS.includes(key));
  const newProblemKeys = critical.filter((key) => !ack.openKeys.includes(key));
  const inactiveReason =
    ack.closedAt !== null || (ack.kind === 'work' && critical.length === 0)
      ? 'resolved'
      : Date.parse(ack.until) <= now.getTime()
        ? 'expired'
        : newProblemKeys.length > 0
          ? 'new_problem'
          : null;
  return { active: inactiveReason === null, inactiveReason, newProblemKeys };
}
