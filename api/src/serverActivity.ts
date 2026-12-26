import { serviceState, staleAfterHours, HEALTH_STALE_HOURS } from './attention.js';
import type { Db } from './db.js';
import { describeProblems, eventTitle, humanMessage, techLines, toLoosePayload, viewStages } from './eventText.js';
import { addDays, nightStartMs } from './kyivTime.js';
import type {
  BackupRunView,
  EventPageView,
  EventView,
  MaintenanceRunView,
  MaintenanceSummary,
  RecoveryView,
  ServiceHistoryView,
  ServiceState,
  TaskRunView,
} from './monitorViews.js';
import type { BackupNightRow } from './nightStore.js';
import { eventOutcome, isCompleteCopy, QUIET_HEALTH_SQL, runDuration, streamOutcome, summarizeBackup } from './nightSummary.js';
import type { EventRow } from './repository.js';
import type { EventKind, EventPageQuery } from './schemas.js';
import { parseEventPayload, type LatestCategoryStatus } from './serverStatus.js';

const STREAMS: Record<EventKind, string[]> = {
  backup: ['backup', 'backup_notice'],
  baza: ['baza_sync'],
  maintenance: ['maintenance'],
  health: ['health'],
  other: ['other', 'heartbeat'],
};
const KIND = new Map(Object.entries(STREAMS).flatMap(([kind, streams]) => streams.map((stream) => [stream, kind as EventKind])));
const TIME = 'COALESCE(occurred_at, created_at)';
const eventAt = (row: EventRow): string => row.occurred_at ?? row.created_at;

export interface TimeRange {
  from: string;
  to: string;
}
// Ночі періоду — від полудня до полудня; остання ніч триває досі.
export function periodRange(period: { from: string; to: string; latest: string }, now: Date): TimeRange {
  const end = period.to === period.latest ? now.getTime() : nightStartMs(addDays(period.to, 1)) - 1;
  return { from: new Date(nightStartMs(period.from)).toISOString(), to: new Date(Math.min(end, now.getTime())).toISOString() };
}

const cursorOf = (row: EventRow): string => `${eventAt(row)}_${row.id}`;

const problemsOf = (payload: unknown, fine: boolean): { reasons: string[]; tech: string[] } =>
  fine ? { reasons: [], tech: [] } : { reasons: describeProblems(payload), tech: techLines(payload) };

function toEventView(row: EventRow): EventView {
  const payload = toLoosePayload(parseEventPayload(row.payload));
  const { stages: _stages, ...details } = payload.details;
  const kind = KIND.get(row.stream) ?? 'other';
  const outcome = eventOutcome({ stream: row.stream, severity: row.severity, payload, at: eventAt(row) });
  return {
    id: row.id,
    serverId: row.server_id,
    at: eventAt(row),
    receivedAt: row.created_at,
    kind,
    category: row.category,
    severity: row.severity,
    title: eventTitle(kind, outcome, payload),
    outcome,
    message: humanMessage(payload.message),
    ...problemsOf(payload, row.severity === 'SUCCESS' || outcome === 'ok'),
    stages: viewStages(payload.details),
    details,
  };
}

const startOf = (at: string, durationMs: number | null): string | null =>
  durationMs === null ? null : new Date(Date.parse(at) - durationMs).toISOString();

export function summarizeMaintenance({ severity, payload, occurredAt }: Pick<LatestCategoryStatus, 'severity' | 'payload' | 'occurredAt'>): MaintenanceSummary {
  const durationMs = runDuration(toLoosePayload(payload).details);
  return { outcome: streamOutcome('maintenance', severity, payload), startedAt: startOf(occurredAt, durationMs), finishedAt: occurredAt, durationMs };
}

function toMaintenanceRun(row: EventRow): MaintenanceRunView {
  const payload = toLoosePayload(parseEventPayload(row.payload));
  const summary = summarizeMaintenance({ severity: row.severity, payload, occurredAt: eventAt(row) });
  return {
    eventId: row.id,
    ...summary,
    ...problemsOf(payload, summary.outcome === 'ok'),
    stages: viewStages(payload.details),
  };
}

export const isRecognizedBackup = (row: EventRow): boolean =>
  summarizeBackup({ stream: 'backup', severity: row.severity, payload: parseEventPayload(row.payload), at: eventAt(row) }) !== null;

function toBackupRun(row: EventRow): BackupRunView {
  const payload = parseEventPayload(row.payload);
  const { details } = toLoosePayload(payload);
  const run = summarizeBackup({ stream: 'backup', severity: row.severity, payload, at: eventAt(row) });
  const outcome = run === null || run.outcome === 'skipped' ? 'failed' : run.outcome;
  return {
    eventId: row.id,
    outcome,
    startedAt: run?.startedAt ?? null,
    finishedAt: eventAt(row),
    durationMs: run?.durationMs ?? null,
    generationId: run?.generationId ?? null,
    published: run?.published ?? null,
    enabled: run?.enabled ?? null,
    sftp: run?.sftp ?? 'unknown',
    smb: run?.smb ?? 'unknown',
    ...problemsOf(payload, outcome === 'ok'),
    stages: viewStages(details),
  };
}

const nightAsRun = (night: BackupNightRow): BackupRunView => ({
  eventId: null,
  outcome: night.outcome === 'skipped' ? 'failed' : night.outcome,
  startedAt: night.started_at,
  finishedAt: night.finished_at,
  durationMs: night.duration_ms,
  generationId: night.generation_id,
  published: night.published_count,
  enabled: night.enabled_count,
  sftp: night.sftp ?? 'unknown',
  smb: night.smb ?? 'unknown',
  reasons: night.reason === null ? [] : [night.reason],
  stages: null,
});

const BAZA = ['BAZA_APP', 'BAZA_WWW'];
const RECOVERY_COPIES = 4;

// Усе, що про сервер можна дізнатися лише зі збережених подій.
export class ServerActivity {
  constructor(private readonly db: Db) {}

  events(query: EventPageQuery, servers: string[], range: TimeRange | null): EventPageView {
    const where = ['1 = 1'];
    const params: unknown[] = [];
    const add = (sql: string, ...values: unknown[]): void => {
      where.push(sql);
      params.push(...values);
    };
    if (servers.length === 1) {
      add('server_id = ?', servers[0]);
    } else {
      add('server_id IN (SELECT value FROM json_each(?))', JSON.stringify(servers));
    }
    if (range) {
      add(`${TIME} >= ? AND ${TIME} <= ?`, range.from, range.to);
    }
    if (query.before !== undefined) {
      const split = query.before.lastIndexOf('_');
      add(`(${TIME}, id) < (?, ?)`, query.before.slice(0, split), Number(query.before.slice(split + 1)));
    }
    if (query.kind !== undefined) {
      add(`stream IN (${STREAMS[query.kind].map(() => '?').join(', ')})`, ...STREAMS[query.kind]);
    }
    if (query.result === 'bad') {
      // Спершу колонки індексу: тіло читається лише в рядках, що їх пройшли.
      add(`severity <> 'SUCCESS' AND NOT ${QUIET_HEALTH_SQL}`);
    }
    const index = servers.length === 1 ? 'idx_events_server_time' : 'idx_events_time';
    const rows = this.db
      .prepare(`SELECT * FROM events INDEXED BY ${index} WHERE ${where.join(' AND ')} ORDER BY ${TIME} DESC, id DESC LIMIT ?`)
      .all(...params, query.limit + 1) as EventRow[];
    const page = rows.slice(0, query.limit);
    return { events: page.map(toEventView), next: rows.length > page.length ? cursorOf(page[page.length - 1]) : null };
  }

  // Останні події сервера у вигляді 1.0 і продовження для /events.
  recent(serverId: string, limit: number): { rows: EventRow[]; next: string | null } {
    const rows = this.db
      .prepare(`SELECT * FROM events INDEXED BY idx_events_server_time WHERE server_id = ? ORDER BY ${TIME} DESC, id DESC LIMIT ?`)
      .all(serverId, limit + 1) as EventRow[];
    const page = rows.slice(0, limit);
    return { rows: page, next: rows.length > limit ? cursorOf(page[limit - 1]) : null };
  }

  private latest(serverId: string, stream: string, limit: number, extra = ''): EventRow[] {
    return this.db
      .prepare(
        `SELECT * FROM events WHERE server_id = ? AND stream = ? ${extra}
         ORDER BY ${TIME} DESC, created_at DESC, id DESC LIMIT ?`,
      )
      .all(serverId, stream, limit) as EventRow[];
  }

  // Останній прогін, результат якого зрозумілий.
  private lastRun(serverId: string): BackupRunView | null {
    const row = this.latest(serverId, 'backup', 50).find((event) => isRecognizedBackup(event));
    return row ? toBackupRun(row) : null;
  }

  private completeCopies(serverId: string, limit: number): EventRow[] {
    return this.latest(
      serverId,
      'backup',
      limit,
      "AND CASE WHEN json_valid(payload) THEN json_extract(payload, '$.details.status') = 'COMPLETE' ELSE 0 END",
    );
  }

  private inRange(serverId: string, streams: string[], { from, to }: TimeRange): EventRow[] {
    return this.db
      .prepare(
        `SELECT * FROM events INDEXED BY idx_events_server_time
         WHERE server_id = ? AND ${TIME} >= ? AND ${TIME} <= ? AND stream IN (SELECT value FROM json_each(?))
         ORDER BY ${TIME} DESC, id DESC`,
      )
      .all(serverId, from, to, JSON.stringify(streams)) as EventRow[];
  }

  // nights — від давньої до новішої: заміна подіям, які вже видалено.
  lastRuns(serverId: string, nights: BackupNightRow[]): {
    lastBackup: BackupRunView | null;
    lastAttempt: BackupRunView | null;
    lastMaintenance: MaintenanceRunView | null;
    lastMaintenanceOk: MaintenanceRunView | null;
  } {
    const complete = this.completeCopies(serverId, 1)[0];
    const night = nights.filter(({ outcome }) => isCompleteCopy(outcome)).at(-1);
    const attempt = this.lastRun(serverId);
    // Пропущений запуск обслуговування — не обслуговування.
    const done = "AND CASE WHEN json_valid(payload) THEN json_extract(payload, '$.details.exitCode') IS NOT 20 ELSE 1 END";
    const maintenance = this.latest(serverId, 'maintenance', 1, done)[0];
    const maintenanceOk = this.latest(serverId, 'maintenance', 1, `${done} AND severity IN ('SUCCESS', 'WARNING')`)[0];
    return {
      lastBackup: complete ? toBackupRun(complete) : night ? nightAsRun(night) : null,
      lastAttempt: attempt && attempt.eventId !== complete?.id ? attempt : null,
      lastMaintenance: maintenance ? toMaintenanceRun(maintenance) : null,
      lastMaintenanceOk: maintenanceOk ? toMaintenanceRun(maintenanceOk) : null,
    };
  }

  runs(serverId: string, range: TimeRange): TaskRunView[] {
    const rows = this.inRange(serverId, ['backup', 'backup_notice', 'baza_sync', 'maintenance', 'health'], range);
    return rows.flatMap((row): TaskRunView[] => {
      const payload = toLoosePayload(parseEventPayload(row.payload));
      const at = eventAt(row);
      const isCopy = row.stream === 'backup' || row.stream === 'backup_notice';
      const run = isCopy ? summarizeBackup({ stream: row.stream, severity: row.severity, payload, at }) : null;
      if (isCopy && run === null) {
        // Проміжне сповіщення, а не запуск завдання.
        return [];
      }
      const durationMs = runDuration(payload.details);
      const result = eventOutcome({ stream: row.stream, severity: row.severity, payload, at });
      return [
        {
          eventId: row.id,
          task: isCopy ? 'ARCHIV' : row.stream === 'baza_sync' ? 'SyncBAZA' : row.stream === 'maintenance' ? 'MAINTENANCE' : 'HEALTH',
          startedAt: run?.startedAt ?? startOf(at, durationMs),
          finishedAt: at,
          durationMs,
          result,
          text: eventTitle(KIND.get(row.stream)!, result, payload),
        },
      ];
    });
  }

  // Прогони, під час яких BRAVO зупиняв служби.
  maintenanceWindows(serverId: string, range: TimeRange): TimeRange[] {
    return this.inRange(serverId, ['maintenance'], range).flatMap((row) => {
      const run = toMaintenanceRun(row);
      const stopped = run.stages?.some(({ name, status }) => name === 'Зупинка служб' && status !== 'skipped');
      return stopped && run.startedAt ? [{ from: run.startedAt, to: run.finishedAt }] : [];
    });
  }

  services(serverId: string, profile: string | null, range: TimeRange, now: Date): ServiceHistoryView[] {
    const rows = this.db
      .prepare(
        `SELECT ${TIME} AS at, json_extract(payload, '$.services') AS services FROM events
         WHERE server_id = ? AND stream = 'health'
           AND CASE WHEN json_valid(payload) THEN json_type(payload, '$.services') = 'array' ELSE 0 END
         ORDER BY ${TIME}, created_at, id`,
      )
      .all(serverId) as { at: string; services: string }[];
    type Item = { name?: unknown; status?: unknown; startMode?: unknown } | null;
    const snapshots = rows.map(({ at, services }) => ({ at, items: JSON.parse(services) as Item[] }));
    const last = snapshots.at(-1);
    if (!last) {
      return [];
    }
    const staleMs = staleAfterHours(profile, HEALTH_STALE_HOURS) * 3_600_000;
    return last.items.flatMap((item): ServiceHistoryView[] => {
      if (typeof item?.name !== 'string') {
        return [];
      }
      // Стан тримається до наступного знімка, але не довше, ніж дані свіжі.
      const spans: ServiceHistoryView['spans'] = [];
      const push = (from: string, to: string, state: ServiceState): void => {
        const previous = spans.at(-1);
        if (from >= to) {
          return;
        }
        if (previous?.state === state) {
          previous.to = to;
        } else {
          spans.push({ from, to, state });
        }
      };
      const observed = snapshots.flatMap(({ at, items }) => {
        const found = items.find((other) => other?.name === item.name);
        return found ? [{ at, state: serviceState(found) }] : [];
      });
      let since: string | null = null;
      observed.forEach(({ at, state }, i) => {
        if (i > 0 && observed[i - 1].state !== state) {
          since = at;
        }
        const next = observed[i + 1]?.at ?? (range.to > at ? range.to : at);
        const staleAt = new Date(Date.parse(at) + staleMs).toISOString();
        push(at, next < staleAt ? next : staleAt, state);
        push(staleAt, next, 'unknown');
      });
      const clipped = spans
        .filter(({ from, to }) => to > range.from && from < range.to)
        .map((span) => ({ ...span, from: span.from > range.from ? span.from : range.from, to: span.to < range.to ? span.to : range.to }));
      const start = clipped[0]?.from ?? range.to;
      if (start > range.from) {
        clipped.unshift({ from: range.from, to: start, state: 'unknown' });
      }
      return [
        {
          name: item.name,
          state: now.getTime() - Date.parse(last.at) > staleMs ? 'unknown' : serviceState(item),
          startMode: typeof item.startMode === 'string' ? item.startMode : null,
          reportedAt: last.at,
          since,
          knownFrom: observed[0].at,
          spans: clipped,
        },
      ];
    });
  }

  recovery(serverId: string, nights: BackupNightRow[]): Pick<RecoveryView, 'copies' | 'lastFailedRun' | 'baza'> {
    const fromEvents = this.completeCopies(serverId, RECOVERY_COPIES).map(toBackupRun);
    // Ночі живуть довше за події, але лише по одній копії на ніч.
    const seen = new Set(fromEvents.map(({ generationId }) => generationId));
    const older = nights
      .filter(({ outcome, generation_id: id }) => isCompleteCopy(outcome) && !seen.has(id))
      .map(nightAsRun);
    const copies = [...fromEvents, ...older]
      .filter((run): run is BackupRunView & { generationId: string } => run.generationId !== null)
      .sort((a, b) => (a.finishedAt < b.finishedAt ? 1 : -1))
      .slice(0, RECOVERY_COPIES);
    const newest = this.lastRun(serverId);
    const failed = newest && !isCompleteCopy(newest.outcome) && !(copies[0]?.finishedAt > newest.finishedAt) ? newest : null;
    return {
      copies: copies.map(({ generationId, startedAt, finishedAt, published, enabled, sftp, smb }) => ({
        generationId, dataAt: startedAt, finishedAt, published, enabled, sftp, smb,
      })),
      lastFailedRun: failed && { finishedAt: failed.finishedAt, outcome: failed.outcome, reason: failed.reasons[0] ?? null },
      baza: this.lastBaza(serverId),
    };
  }

  // BAZA синхронізується окремо й у копію не входить.
  private lastBaza(serverId: string): RecoveryView['baza'] {
    const found = new Map(BAZA.map((component) => [component, { component, localAt: null as string | null, sftpAt: null as string | null }]));
    const rows = [...this.latest(serverId, 'backup', 200), ...this.latest(serverId, 'baza_sync', 200)];
    for (const row of rows) {
      const { details } = toLoosePayload(parseEventPayload(row.payload));
      const at = eventAt(row);
      const done = new Set((viewStages(details) ?? []).filter(({ status }) => status === 'ok' || status === 'warning').map(({ name }) => name));
      const synced = (details.syncBaza === true ? details.components : null) as Record<string, { success?: unknown } | null> | null;
      for (const [component, result] of found) {
        if (done.has(`Локальна синхронізація ${component}`) && at > (result.localAt ?? '')) {
          result.localAt = at;
        }
        if ((done.has(`SFTP: ${component}`) || synced?.[component]?.success === true) && at > (result.sftpAt ?? '')) {
          result.sftpAt = at;
        }
      }
    }
    return [...found.values()].filter(({ localAt, sftpAt }) => localAt !== null || sftpAt !== null);
  }
}
