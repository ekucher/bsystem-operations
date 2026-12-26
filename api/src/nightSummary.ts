import { describeProblems, rawStages, toLoosePayload } from './eventText.js';
import type { EventStream } from './eventStream.js';
import { DAY_MS, kyivWall, kyivWallToMs, nightOf, nightOfWall } from './kyivTime.js';
import type { CopyState, NightOutcome, RunOutcome, StageView } from './monitorViews.js';

export interface BackupRun {
  night: string;
  // skipped — уже працював інший екземпляр: копії немає, але це й не збій.
  outcome: NightOutcome | 'skipped';
  sftp: CopyState;
  smb: CopyState;
  startedAt: string | null;
  finishedAt: string;
  durationMs: number | null;
  generationId: string | null;
  published: number | null;
  enabled: number | null;
  reason: string | null;
}

export const isCompleteCopy = (outcome: string): boolean =>
  outcome === 'ok' || outcome === 'warning' || outcome === 'local_only';
export const isFailedCopy = (outcome: string | undefined): boolean => outcome === 'failed' || outcome === 'partial';

const count = (value: unknown): number | null =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < 1000 ? value : null;

export function runDuration(details: Record<string, unknown>): number | null {
  const ms = details.durationMs;
  return typeof ms === 'number' && ms >= 0 && ms <= 3 * DAY_MS ? Math.round(ms) : null;
}

// «20261225_230000» (з можливим «_1») — місцевий час початку прогону.
function generationWall(id: string): number | null {
  const m = /^(\d{4})(\d\d)(\d\d)_(\d\d)(\d\d)(\d\d)(?:_\d+)?$/.exec(id);
  if (!m) {
    return null;
  }
  const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.000Z`;
  const wall = Date.parse(iso);
  return Number.isNaN(wall) || new Date(wall).toISOString() !== iso ? null : wall;
}

// Прогін починається до своєї події. Пізніший або далекий від неї час —
// збитий годинник: він створив би ніч, якої ще не було. Година запасу — на
// осіннє переведення годинника.
function plausibleWall(id: string | null, finishedMs: number): number | null {
  const wall = id === null ? null : generationWall(id);
  if (wall === null) {
    return null;
  }
  const age = kyivWall(finishedMs) - wall;
  return age >= -DAY_MS / 24 && age <= 2 * DAY_MS ? wall : null;
}

const SFTP_COPY = 'SFTP: резервні копії';
const SMB_COPY = /^(SMB|Копіювання архівів на NAS\/SMB)$/;
// Етапи BRAVO.Archive 5.2 і 5.3. «Копіювання вимкнено» випливає лише з
// відсутності етапу, тож незнайома назва робить висновок неможливим.
const KNOWN_STAGE =
  /^(Архівація \S+|Перевірка (вільного місця|середовища|складу джерел|шляхів|резервних копій)|Локальна синхронізація BAZA_(APP|WWW)|SFTP: (резервні копії|BAZA_(APP|WWW)(\/BAZA_WWW)?)|SMB|Копіювання архівів на NAS\/SMB|Очищення старих (backup generation|журналів)|Post-backup [Hh]ealth|Notification)$/;

export const isOffsiteCopyStage = (name: string): boolean => name === SFTP_COPY || SMB_COPY.test(name);

// Повний прогін, у якому етапу немає, означає «вимкнено»: усі його етапи відомі.
export function namesAllStages(details: Record<string, unknown>): boolean {
  const stages = rawStages(details) ?? [];
  return (
    details.status === 'COMPLETE' &&
    details.truncated !== true &&
    stages.some(({ name }) => name.startsWith('Архівація ')) &&
    stages.every(({ name }) => KNOWN_STAGE.test(name))
  );
}

const PLACE_STATE: Partial<Record<StageView['status'], CopyState>> = { ok: 'ok', warning: 'warning', error: 'failed' };

// Куди дійшла копія за одним прогоном.
export function places(details: Record<string, unknown>): { sftp: CopyState; smb: CopyState } {
  const stages = rawStages(details) ?? [];
  const absent: CopyState = namesAllStages(details) ? 'off' : 'unknown';
  const stateOf = (stage: StageView | undefined): CopyState => (stage ? (PLACE_STATE[stage.status] ?? 'unknown') : absent);
  let sftp = stateOf(stages.find(({ name }) => name === SFTP_COPY));
  let smb = stateOf(stages.find(({ name }) => SMB_COPY.test(name)));
  const bazaFailed = stages.some(({ name, status }) => name.startsWith('SFTP: BAZA') && status === 'error');
  if (sftp === 'ok' && bazaFailed) {
    sftp = 'warning';
  }
  if (details.exitCode === 50 && !bazaFailed && sftp !== 'warning') {
    sftp = 'failed';
  }
  if (details.exitCode === 51) {
    smb = 'failed';
  }
  return { sftp, smb };
}

// null — подія не є підсумком прогону копіювання або її форма незнайома:
// ніч лишиться без даних, а не «успішною».
export function summarizeBackup(event: {
  stream: EventStream;
  severity: string;
  payload: unknown;
  at: string;
}): BackupRun | null {
  const { details } = toLoosePayload(event.payload);
  const skipped = event.stream === 'backup_notice' && details.earlyTermination === true && details.exitCode === 20;
  if (event.stream !== 'backup' && !skipped) {
    return null;
  }
  const bad = event.severity === 'ERROR' || event.severity === 'CRITICAL';
  const { sftp, smb } = places(details);
  let outcome: BackupRun['outcome'];
  if (skipped) {
    outcome = 'skipped';
  } else if (details.status === 'COMPLETE') {
    outcome =
      sftp === 'failed' || smb === 'failed'
        ? 'local_only'
        : event.severity === 'SUCCESS' && !(rawStages(details) ?? []).some(({ status }) => status === 'warning' || status === 'error')
          ? 'ok'
          : 'warning';
  } else if (details.status === 'INCOMPLETE') {
    outcome = 'partial';
  } else if (details.status === 'FAILED' || (bad && typeof details.exitCode === 'number')) {
    outcome = 'failed';
  } else {
    return null;
  }
  const finishedMs = Date.parse(event.at);
  const durationMs = runDuration(details);
  const generationId =
    typeof details.generationId === 'string' && generationWall(details.generationId) !== null ? details.generationId : null;
  const wall = plausibleWall(generationId, finishedMs);
  const startMs =
    wall !== null
      ? kyivWallToMs(wall, finishedMs - (durationMs ?? 0))
      : durationMs !== null
        ? finishedMs - durationMs
        : null;
  return {
    night: wall !== null ? nightOfWall(wall) : nightOf(startMs ?? finishedMs),
    outcome,
    sftp,
    smb,
    startedAt: startMs === null ? null : new Date(startMs).toISOString(),
    finishedAt: event.at,
    durationMs,
    generationId,
    published: count(details.publishedComponentCount),
    enabled: count(details.enabledComponentCount),
    reason: outcome === 'ok' ? null : describeProblems(event.payload)[0].slice(0, 300),
  };
}

// Пропущений через зайняте блокування запуск (код 20) нічого не робив, тож і
// попереднього результату не змінює.
export const isSkippedRun = (payload: unknown): boolean => toLoosePayload(payload).details.exitCode === 20;

// Перевірка стану, у якій усе пройдено, а WARNING і код 10 дали лише записи в
// журналі сервера. Toolkit 5.3 надсилає так і постійні дрібниці, і справжню
// причину (ремонту бази давно не було), тож за зростанням записів стежить
// attention.ts. Бракує числа чи частини даних — подія не спокійна.
export function isQuietHealth({ stream, severity, payload }: { stream: string; severity: string; payload: unknown }): boolean {
  const { details } = toLoosePayload(payload);
  const { stages, logWarningCount } = details;
  return (
    stream === 'health' &&
    severity === 'WARNING' &&
    details.exitCode === 10 &&
    details.warnCount === 0 &&
    details.errorCount === 0 &&
    Number.isInteger(logWarningCount) &&
    (logWarningCount as number) > 0 &&
    details.toolIntegrityShouldBlock === false &&
    details.truncated !== true &&
    Array.isArray(stages) &&
    stages.length > 0 &&
    stages.every((stage) => (stage as { status?: unknown } | null)?.status === 'OK')
  );
}

// Те саме правило для відбору подій у SQL. Збіг обох перевіряє
// nightSummary.test.ts.
export const QUIET_HEALTH_SQL = `(stream = 'health' AND severity = 'WARNING' AND CASE WHEN json_valid(payload) THEN
  json_extract(payload, '$.details.exitCode') IS 10
  AND json_extract(payload, '$.details.warnCount') IS 0
  AND json_extract(payload, '$.details.errorCount') IS 0
  AND json_type(payload, '$.details.logWarningCount') IS 'integer'
  AND json_extract(payload, '$.details.logWarningCount') > 0
  AND json_type(payload, '$.details.toolIntegrityShouldBlock') IS 'false'
  AND json_type(payload, '$.details.truncated') IS NOT 'true'
  AND json_type(payload, '$.details.stages') IS 'array'
  AND json_array_length(payload, '$.details.stages') > 0
  AND NOT EXISTS (
    SELECT 1 FROM json_each(payload, '$.details.stages') AS stage
    WHERE CASE WHEN stage.type = 'object' THEN json_extract(stage.value, '$.status') END IS NOT 'OK')
  ELSE 0 END)`;

// Результат обслуговування й перевірки стану визначає severity, яку Toolkit
// виводить із коду завершення. Успіх із помилковим етапом успіхом не є.
export function streamOutcome(stream: string, severity: string, payload: unknown): RunOutcome {
  if (isQuietHealth({ stream, severity, payload })) {
    return 'ok';
  }
  if (severity !== 'SUCCESS') {
    return severity === 'WARNING' ? 'warning' : 'error';
  }
  const stages = rawStages(toLoosePayload(payload).details) ?? [];
  return stages.some(({ status }) => status === 'error') ? 'warning' : 'ok';
}

// Результат будь-якої події для людини.
export function eventOutcome(event: { stream: EventStream; severity: string; payload: unknown; at: string }): RunOutcome | 'skipped' {
  if (isSkippedRun(event.payload)) {
    return 'skipped';
  }
  return isFailedCopy(summarizeBackup(event)?.outcome) ? 'error' : streamOutcome(event.stream, event.severity, event.payload);
}

// null — запуск пропущено.
export function summarizeStreamNight(event: { stream: string; severity: string; payload: unknown; at: string }): {
  night: string;
  outcome: RunOutcome;
  durationMs: number | null;
} | null {
  if (isSkippedRun(event.payload)) {
    return null;
  }
  const durationMs = runDuration(toLoosePayload(event.payload).details);
  return { night: nightOf(Date.parse(event.at) - (durationMs ?? 0)), outcome: streamOutcome(event.stream, event.severity, event.payload), durationMs };
}
