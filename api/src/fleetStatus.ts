// Рядок екрана «Стан серверів»: по одному кружечку на етап. Зелений — лише за
// свіжим добрим результатом самого етапу. Кожна проблема картки сервера
// (attention.ts) є і тут: у своєму стовпці або в other, тож рядок не «Гаразд».
// Виняток один — health:log (записів у журналі стало більше): усі перевірки
// пройдено, а сам журнал ні про який етап не свідчить.
import { HEALTH_STALE_HOURS, MAINTENANCE_STALE_HOURS, openProblem, serviceState, staleAfterHours, type AttentionInput, type StateKey } from './attention.js';
import { BAZA_PARTS, isStopped } from './bazaCloud.js';
import { delayedRepair, eventTitle, INTERRUPTED, isBlocked, isInterruptedRepair, problemCauses, rawStages, stageCause, STATUS_COLUMNS, STATUS_WORDS, toLoosePayload, type ProblemCause } from './eventText.js';
import { DAY_MS, kyivWall, shortKyivTime } from './kyivTime.js';
import type { AttentionReason, ServerStatusRow, StageView, StatusCell, StatusColumn, StatusState } from './monitorViews.js';
import { isFailedCopy, isSkippedRun, namesAllStages, places, summarizeBackup } from './nightSummary.js';
import type { LatestCategoryStatus } from './serverStatus.js';

export interface StatusInput {
  id: string;
  server: AttentionInput;
  attention: AttentionReason[];
  // Коли до хмари й мережевої папки востаннє передано повну копію.
  sentAt: { sftp: string | null; smb: string | null };
  // Чи прострочено копію з таким часом (BACKUP_OVERDUE_HOURS і режим роботи).
  isCopyOverdue: (at: string) => boolean;
  // Усі збережені події потоку, найновіші першими.
  events: (key: StateKey) => Iterable<LatestCategoryStatus>;
  // Події, що згадують зупинку захисту BAZA, найновіші першими.
  bazaStops: () => { key: StateKey; entry: LatestCategoryStatus }[];
  now: Date;
}

const HOUR_MS = 3_600_000;
const REPAIR_DAYS = 7;
const RANK: Record<StatusState, number> = { none: 0, ok: 1, warning: 2, error: 3 };

const isBadEvent = (severity: string): boolean => severity === 'ERROR' || severity === 'CRITICAL';

// Куди віднести проблему кроку. null — окремого стовпця немає.
const COLUMN_OF = new Map<string, StatusColumn | null>([
  ['Перевірка вільного місця', 'disk'],
  ['problems', 'disk'],
  ['Очищення старих журналів', 'disk'],
  ['Очищення старих backup generation', 'disk'],
  ['Очистка старих даних/логів', 'disk'],
  ['SFTP: резервні копії', 'sftp'],
  ['SMB', 'smb'],
  ['Копіювання архівів на NAS/SMB', 'smb'],
  ['NAS/SMB', 'smb'],
  ['Керовані служби', 'services'],
  ['Зупинка служб', 'services'],
  ['Повторна зупинка служб перед архівацією', 'services'],
  ['Відновлення стану служб', 'services'],
  ['Реставрація моделі', 'repair'],
  ['Перевірка розмірів .md', 'fileSize'],
  ['Контроль діапазонів ID', 'ids'],
  ['Обробка trace і логів', 'logs'],
  ['Trace: добовий архів і SFTP', 'logs'],
  ['Міграція старих журналів', 'logs'],
  ['Архівація після maintenance', 'backup'],
  ['Локальні резервні копії', 'backup'],
  ['Відновлюваність (restore drill)', 'backup'],
  ['Notification', null],
]);

function columnOf(key: StateKey, code: string, exitCode: unknown): StatusColumn | null {
  if (key === 'bazaSync' || code.includes('BAZA')) {
    return 'baza';
  }
  if (key === 'backup' && (code === 'код 50' || code === 'код 51')) {
    return code === 'код 50' ? 'sftp' : 'smb';
  }
  // Не вдався сам ремонт або архів бази, зроблений перед ним.
  if (key === 'maintenance' && (code === 'код 43' || (code === 'Очистка старих даних/логів' && exitCode === 41))) {
    return 'repair';
  }
  const known = COLUMN_OF.get(code);
  return known !== undefined ? known : key === 'backup' ? 'backup' : null;
}

const causeCell = ({ text, meaning, action, tech }: ProblemCause, bad: boolean, at: string): StatusCell => ({
  // Зупинка захисту BAZA й обірваний ремонт — завжди збій.
  state: bad || isStopped({ tech }) || isInterruptedRepair({ tech }) ? 'error' : 'warning',
  text,
  ...(meaning && { meaning }),
  ...(action && { action }),
  ...(tech && { tech }),
  at,
});

// Причини, які картка показує за останнім прогоном кожного потоку.
function* currentProblems({ server, attention }: StatusInput): Generator<[StatusColumn | null, StatusCell]> {
  const toCell = ({ level, text, meaning, action, tech, at }: AttentionReason): StatusCell => ({
    state: level === 'critical' ? 'error' : 'warning', text, ...(meaning && { meaning }), ...(action && { action }), ...(tech && { tech }), at,
  });
  const offsite = new Set<StatusColumn>();
  const last = server.latestByCategory.backup;
  const failed = !!last && isFailedCopy(summarizeBackup({ stream: 'backup', severity: last.severity, payload: last.payload, at: last.occurredAt })?.outcome);
  for (const reason of attention) {
    const [prefix, name] = reason.key.split(':');
    if (['pending', 'offline', 'first-signal', 'key'].includes(prefix)) {
      yield ['connection', toCell(reason)];
    } else if (prefix === 'service') {
      yield ['services', toCell(reason)];
    } else if (prefix === 'offsite') {
      offsite.add(name as 'sftp' | 'smb');
      yield [name as 'sftp' | 'smb', toCell(reason)];
    } else if (reason.key === 'parts:less' || reason.key === 'backup:unrecognized') {
      yield ['backup', toCell(reason)];
    } else if ((reason.key === 'backup:overdue' || reason.key === 'backup:first') && !failed) {
      // Прострочення пояснює сам збій копії. Першої копії ще чекають —
      // результату немає, але це й не проблема.
      yield ['backup', { ...toCell(reason), state: reason.level === 'critical' ? 'error' : 'none' }];
    } else if (prefix === 'stale') {
      // Звіту не було зовсім: які етапи були б у ньому, невідомо.
      yield [null, toCell(reason)];
    }
  }
  if (server.status !== 'approved') {
    return;
  }
  const unrecognized = server.unrecognizedBackup;
  if (unrecognized && isBadEvent(unrecognized.severity)) {
    yield ['backup', causeCell(problemCauses(unrecognized.payload)[0], true, unrecognized.occurredAt)];
  }
  // Зупинені служби вже названо поіменно.
  const named = attention.some(({ key, level }) => key.startsWith('service:') && level === 'critical');
  for (const key of ['backup', 'maintenance', 'health', 'bazaSync'] as const) {
    const problem = openProblem(key, server);
    if (!problem) {
      continue;
    }
    const { entry, causes } = problem;
    const { severity, payload, occurredAt: at } = entry;
    const noCopy = key === 'backup' && failed;
    if (noCopy) {
      yield ['backup', { ...causeCell(causes[0], true, at), text: eventTitle('backup', 'error', payload) }];
    }
    for (const cause of causes) {
      const column = columnOf(key, cause.code, toLoosePayload(payload).details.exitCode);
      const known = (noCopy && column === 'backup') || (key === 'backup' && column && offsite.has(column)) || (named && cause.code === 'Керовані служби');
      if (!known) {
        yield [column, causeCell(cause, noCopy || isBadEvent(severity), at)];
      }
    }
  }
}

const none = (words: { text: string; meaning?: string }): StatusCell => ({ state: 'none', ...words, at: null });
const NO_DATA = none(STATUS_WORDS.noData);
const OFF = none(STATUS_WORDS.off);
const ok = (at: string): StatusCell => ({ state: 'ok', ...STATUS_WORDS.ok, at });

function stale(cell: StatusCell, isStale: boolean, words: { text: string; meaning: string; action: string }, now: Date): StatusCell {
  return cell.state === 'ok' && isStale ? { state: 'warning', ...words, text: `${words.text}, востаннє ${shortKyivTime(cell.at!, now)}`, at: cell.at } : cell;
}

// Подія, розібрана один раз на всі свої етапи.
interface Run {
  entry: LatestCategoryStatus;
  details: Record<string, unknown>;
  stages: StageView[];
}
function toRun(entry: LatestCategoryStatus): Run {
  const { details } = toLoosePayload(entry.payload);
  return { entry, details, stages: rawStages(details) ?? [] };
}

// Останній результат етапу. undefined — цей прогін про нього нічого не каже:
// «не заплановано» й «уже виконано» результатом не є.
function stageCell(stage: StageView | undefined, { entry: { severity, occurredAt: at }, details }: Run): StatusCell | undefined {
  if (!stage || (stage.status === 'skipped' && !isBlocked(stage))) {
    return stage?.details === 'вимкнено' ? OFF : undefined;
  }
  if (stage.status === 'unknown') {
    return undefined;
  }
  return stage.status === 'ok'
    ? ok(at)
    : causeCell(stageCause(stage, details.exitCode), stage.status !== 'warning' && isBadEvent(severity), at);
}

type Found = Map<string, StatusCell>;
// Йде від найновішої події, доки не знайде результат кожного з wanted або не
// дійде до часу since, давніше за який результат уже нічого не змінить.
function lastResults(
  events: Iterable<LatestCategoryStatus>,
  wanted: string[],
  read: (run: Run, name: string) => StatusCell | undefined,
  since: (name: string) => string = () => '',
): Found {
  const found: Found = new Map();
  let open = wanted;
  for (const entry of events) {
    const run = isSkippedRun(entry.payload) ? null : toRun(entry);
    open = open.filter((name) => {
      if (entry.occurredAt <= since(name)) {
        return false;
      }
      const cell = run ? read(run, name) : undefined;
      if (cell) {
        found.set(name, cell);
      }
      return !cell;
    });
    if (open.length === 0) {
      break;
    }
  }
  return found;
}

const DISK = 'Перевірка вільного місця';
const REPAIR = 'Реставрація моделі';
// Той самий крок, але разом із «запланований ремонт не відбувся».
const REPAIR_OR_DELAY = 'ремонт або його пропуск';
const MAINTENANCE = [DISK, REPAIR, REPAIR_OR_DELAY, 'Перевірка розмірів .md', 'Контроль діапазонів ID', 'Обробка trace і логів', 'Trace: добовий архів і SFTP'];

function maintenanceResult(run: Run, name: string): StatusCell | undefined {
  const { entry, details, stages } = run;
  if (name === REPAIR_OR_DELAY) {
    const repair = stages.find((one) => one.name === REPAIR);
    const delayed = repair && delayedRepair(repair);
    return delayed ? causeCell(delayed, false, entry.occurredAt) : maintenanceResult(run, REPAIR);
  }
  const stage = stages.find((one) => one.name === name);
  // Завершене обслуговування називає всі свої кроки; лише ремонту Toolkit 5.2
  // не згадував, коли той не був запланований.
  const absent = !stage && name !== REPAIR && stages.length > 0 && details.truncated !== true && !isBadEvent(entry.severity);
  return absent ? OFF : stageCell(stage, run);
}

// Обірваний ремонт лишає слід, і доки його не прибрано, обслуговування служб
// не зупиняє. Тож новіша «Зупинка служб» зі станом «готово» означає, що
// сліду немає (або BRAVO не може його прочитати); саме лише «не заплановано» ним не є.
function maintenanceReader(): typeof maintenanceResult {
  let resolved = false;
  return (run, name) => {
    const step = (title: string) => run.stages.find((one) => one.name === title);
    const interrupted = INTERRUPTED.test(step(REPAIR)?.details ?? '');
    if (interrupted && resolved && (name === REPAIR || name === REPAIR_OR_DELAY)) {
      return undefined;
    }
    resolved ||= !interrupted && step('Зупинка служб')?.status === 'ok';
    return maintenanceResult(run, name);
  };
}

const LOCAL = BAZA_PARTS.map((part) => `Локальна синхронізація ${part}`);
const SENT = BAZA_PARTS.map((part) => `SFTP: ${part}`);

function backupResult(run: Run, name: string): StatusCell | undefined {
  const { entry, details, stages } = run;
  if (name === 'sftp' || name === 'smb') {
    const state = places(details)[name];
    const stage = stages.find((one) => columnOf('backup', one.name, null) === name);
    // Збій BAZA в цьому ж прогоні стану самої копії в хмарі не змінює.
    return state === 'failed'
      ? causeCell(stage?.status === 'error' ? stageCause(stage, details.exitCode) : problemCauses(entry.payload)[0], true, entry.occurredAt)
      : (stageCell(stage, run) ?? (state === 'off' ? OFF : undefined));
  }
  const stage = stages.find((one) => one.name === name);
  return stage ? stageCell(stage, run) : name !== DISK && namesAllStages(details) ? OFF : undefined;
}

// Окрема синхронізація BAZA: результат кожної частини — у components.
function syncResult({ entry, details }: Run, name: string): StatusCell | undefined {
  const { severity, payload, occurredAt: at } = entry;
  const bad = isBadEvent(severity);
  if (details.earlyTermination === true && !bad) {
    // Завершено без роботи: передачу вимкнено або BAZA на сервері немає.
    return OFF;
  }
  const components = details.components as Record<string, { status?: unknown; success?: unknown } | null> | null | undefined;
  if (typeof components !== 'object' || components === null || Object.keys(components).length === 0) {
    // Яку саме частину передано, не названо: це ще не доказ.
    return bad ? causeCell(problemCauses(payload)[0], true, at) : undefined;
  }
  const part = components[name.slice('SFTP: '.length)];
  if (!part) {
    return OFF;
  }
  if (part.success === true) {
    // Змінені файли лише відкладено вбік, нові передасть наступний запуск.
    return part.status === 'MUTATION_AUTO_ARCHIVED' ? undefined : ok(at);
  }
  // Частину саме синхронізує інший процес: ні успіх, ні збій.
  return part.status === 'SKIPPED_CONCURRENT' && !bad
    ? undefined
    : causeCell(problemCauses(payload).find(({ code }) => code.startsWith(name.slice('SFTP: '.length))) ?? problemCauses(payload)[0], bad, at);
}

// Етапи перевірки стану, у порядку їх виконання.
const CHECKS = ['Керовані служби', 'Локальні резервні копії', 'Відновлюваність (restore drill)', ...BAZA_PARTS.map((part) => `${part} (локальна копія)`), 'SFTP: резервні копії', ...SENT, 'NAS/SMB'];

function healthResult(run: Run, name: string): StatusCell | undefined {
  const { entry, stages } = run;
  const stage = stages.find((one) => one.name === name);
  if (stage) {
    return stageCell(stage, run);
  }
  // Вимкненого етапу перевірка не називає, але й обірвана теж.
  const passed = stages.some((one) => CHECKS.indexOf(one.name) > CHECKS.indexOf(name) || one.name === 'Сповіщення');
  return stages.length > 0 && (passed || !isBadEvent(entry.severity)) ? OFF : undefined;
}

const newer = (a: StatusCell | undefined, b: StatusCell | undefined): StatusCell | undefined => ((a?.at ?? '') >= (b?.at ?? '') ? (a ?? b) : b);

// Найгірший; серед рівних добрих — найдавніший, серед інших — перший.
function worst(cells: (StatusCell | undefined)[]): StatusCell {
  return cells
    .filter((cell) => cell !== undefined)
    .reduce(
      (found, cell) =>
        RANK[cell.state] > RANK[found.state] || (cell.state === 'ok' && found.state === 'ok' && cell.at! < found.at!) || found === NO_DATA ? cell : found,
      NO_DATA,
    );
}

function servicesResult({ services, server_profile: profile }: AttentionInput, now: Date): StatusCell {
  const states = (services?.items ?? []).map((item) => serviceState((item ?? {}) as { status?: unknown; startMode?: unknown }));
  if (!services || states.length === 0) {
    return NO_DATA;
  }
  if (states.every((state) => state === 'disabled')) {
    return none(STATUS_WORDS.servicesOff);
  }
  // Зупинені служби вже назвала картка.
  const old = now.getTime() - Date.parse(services.reportedAt) > staleAfterHours(profile, HEALTH_STALE_HOURS) * HOUR_MS;
  return stale(ok(services.reportedAt), old, STATUS_WORDS.stale, now);
}

const kyivDay = (ms: number): number => Math.floor(kyivWall(ms) / DAY_MS);

export function serverStatus(input: StatusInput): ServerStatusRow {
  const { server, sentAt, isCopyOverdue, events, bazaStops, now } = input;
  const problems = [...currentProblems(input)];
  const approved = server.status === 'approved';
  const backups = lastResults(approved ? events('backup') : [], ['sftp', 'smb', DISK, ...LOCAL, ...SENT], backupResult);
  const syncs = lastResults(approved ? events('bazaSync') : [], SENT, syncResult);
  const upkeep = lastResults(approved ? events('maintenance') : [], MAINTENANCE, maintenanceReader());

  const copyAt = server.last_backup_ok_at;
  // Збій, знайдений перевіркою стану, діє до її наступного справжнього
  // результату або до пізнішого успіху самого етапу.
  const okAt = (...results: (StatusCell | undefined)[]): string =>
    results.reduce((at, cell) => (cell?.state === 'ok' && cell.at! > at ? cell.at! : at), '');
  const doneAt = new Map<string, string>([
    ['SFTP: резервні копії', (okAt(backups.get('sftp')) && sentAt.sftp) || ''],
    ['NAS/SMB', (okAt(backups.get('smb')) && sentAt.smb) || ''],
    ['Локальні резервні копії', copyAt ?? ''],
    ...BAZA_PARTS.map((part, i): [string, string] => [`${part} (локальна копія)`, okAt(backups.get(LOCAL[i]))]),
    ...SENT.map((name): [string, string] => [name, okAt(backups.get(name), syncs.get(name))]),
  ]);
  const checks = lastResults(approved ? events('health') : [], CHECKS, healthResult, (name) => doneAt.get(name) ?? '');
  const checked = (column: StatusColumn): StatusCell[] =>
    [...checks].flatMap(([name, cell]) => (RANK[cell.state] > RANK.ok && columnOf('health', name, null) === column ? [cell] : []));
  const sent = (place: 'sftp' | 'smb'): StatusCell | undefined => {
    const cell = backups.get(place);
    // Передана частина неповної копії свіжою копією не є.
    const at = sentAt[place];
    return cell?.state !== 'ok' ? cell : at ? stale(ok(at), isCopyOverdue(at), STATUS_WORDS.stale, now) : undefined;
  };
  let stops: ReturnType<StatusInput['bazaStops']> | undefined;
  const bazaSent = (name: string, i: number): StatusCell | undefined => {
    const result = newer(backups.get(name), syncs.get(name));
    // Зупинку захисту знімає лише повна передача: ні вимкнення, ні інший збій.
    if (approved && result?.state !== 'ok') {
      stops ??= bazaStops();
      for (const { key, entry } of stops) {
        const cell = (key === 'backup' ? backupResult : syncResult)(toRun(entry), name);
        if (cell && isStopped(cell) && !server.bazaSentAfter?.(BAZA_PARTS[i], cell.at!, true)) {
          return cell;
        }
      }
    }
    return result;
  };
  const baza = (cell: StatusCell | undefined): StatusCell | undefined => cell && stale(cell, cell.state === 'ok' && isCopyOverdue(cell.at!), STATUS_WORDS.staleBaza, now);
  const limit = staleAfterHours(server.server_profile, MAINTENANCE_STALE_HOURS) * HOUR_MS;
  const daily = (cell: StatusCell | undefined): StatusCell | undefined =>
    cell && stale(cell, cell.state === 'ok' && now.getTime() - Date.parse(cell.at!) > limit, STATUS_WORDS.stale, now);
  // Пропущений ремонт не скасовує збою попереднього.
  const lastRepair = upkeep.get(REPAIR);
  const repair = lastRepair?.state === 'error' ? lastRepair : upkeep.get(REPAIR_OR_DELAY);

  const results: Record<StatusColumn, (StatusCell | undefined)[]> = {
    // Прострочену копію вже названо серед проблем.
    backup: [approved && copyAt && !server.backupOverdue ? ok(copyAt) : undefined],
    sftp: [sent('sftp')],
    smb: [sent('smb')],
    baza: [...LOCAL.map((name) => baza(backups.get(name))), ...SENT.map((name, i) => baza(bazaSent(name, i)))],
    services: [approved ? servicesResult(server, now) : undefined],
    disk: [daily(newer(backups.get(DISK), upkeep.get(DISK)))],
    repair: [repair && stale(repair, repair.state === 'ok' && kyivDay(now.getTime()) - kyivDay(Date.parse(repair.at!)) > REPAIR_DAYS, STATUS_WORDS.staleRepair, now)],
    fileSize: [daily(upkeep.get('Перевірка розмірів .md'))],
    ids: [daily(upkeep.get('Контроль діапазонів ID'))],
    logs: [daily(upkeep.get('Обробка trace і логів')), daily(upkeep.get('Trace: добовий архів і SFTP'))],
    connection: [
      !approved
        ? undefined
        : server.isOnline
          ? { state: 'ok', ...STATUS_WORDS.online, at: server.last_seen_at }
          : { ...none(STATUS_WORDS.offHours), at: server.last_seen_at },
    ],
  };
  const cellOf = (column: StatusColumn | null, own: (StatusCell | undefined)[]): StatusCell => {
    const known = problems.filter(([key]) => key === column).map(([, cell]) => cell);
    // Той самий прогін двічі не рахується.
    const cells = [...known, ...[...own, ...(column ? checked(column) : [])].filter((cell) => !cell || RANK[cell.state] <= RANK.ok || !known.some(({ at }) => at === cell.at))];
    const cell = worst(cells);
    const more = new Set(cells.filter((other) => other && RANK[other.state] > RANK.ok).map((other) => other!.text)).size - 1;
    return more > 0 ? { ...cell, text: `${cell.text} (і ще ${more})` } : cell;
  };
  const cells = Object.fromEntries(STATUS_COLUMNS.map(({ key }) => [key, cellOf(key, results[key])])) as Record<StatusColumn, StatusCell>;
  const other = cellOf(null, []);
  const { state } = worst([...Object.values(cells), other]);
  return {
    serverId: input.id,
    // Без свіжої копії «Гаразд» не буває.
    state: state === 'ok' && cells.backup.state !== 'ok' ? 'none' : state,
    lastSeenAt: server.last_seen_at,
    cells,
    other: other.state === 'none' ? null : other,
  };
}
