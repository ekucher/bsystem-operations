import type { AppConfig } from './config.js';
import type { EventStream } from './eventStream.js';
import type { EventRow, ServerRow } from './repository.js';

export interface LatestCategoryStatus {
  severity: string;
  // Коли подія сталася на сервері; createdAt — коли її отримав API.
  occurredAt: string;
  createdAt: string;
  payload: unknown;
}

// events.payload is stored as a JSON TEXT column (see db.ts) — parsed
// once here rather than at every call site.
export function parseEventPayload(payload: string): unknown {
  try {
    return JSON.parse(payload) as unknown;
  } catch {
    // A row that somehow failed to parse must not crash the whole
    // overview/detail response — surface it as opaque rather than 500.
    return { message: '(не вдалося розпарсити payload)' };
  }
}

// Потоки, які dashboard показує як «останній стан». backup_notice сюди не
// входить: це проміжне сповіщення, а не результат прогону.
const STREAM_KEYS: Partial<Record<EventStream, string>> = {
  backup: 'backup',
  baza_sync: 'bazaSync',
  maintenance: 'maintenance',
  health: 'health',
};

export const toLatestStatus = (row: EventRow): LatestCategoryStatus => ({
  severity: row.severity,
  occurredAt: row.occurred_at ?? row.created_at,
  createdAt: row.created_at,
  payload: parseEventPayload(row.payload),
});

// Overview needs "latest status" for every server on one poll — groups
// the flat rows from the repository by server_id so the route handler
// doesn't repeat this per server.
export function groupLatestEventsByServer(rows: EventRow[]): Map<string, Record<string, LatestCategoryStatus>> {
  const grouped = new Map<string, Record<string, LatestCategoryStatus>>();
  for (const row of rows) {
    const key = STREAM_KEYS[row.stream];
    if (!key) {
      continue;
    }
    if (!grouped.has(row.server_id)) {
      grouped.set(row.server_id, {});
    }
    grouped.get(row.server_id)![key] = toLatestStatus(row);
  }
  return grouped;
}

// The API has no per-server heartbeat interval (agents don't report it) — this uses a
// fleet-wide assumption (config.heartbeatExpectedIntervalMinutes) times
// the missed-heartbeat threshold (grilling Q20: 2 missed = offline).
//
// D5 (Wave 2 hardening): the reference point for "how long has it been
// since we last heard from this server" is `last_heartbeat_at ??
// approved_at`, not `last_heartbeat_at` alone. Without this fallback, a
// server that was JUST approved (last_heartbeat_at is still NULL — its
// agent hasn't sent its first heartbeat yet) had no reference point at
// all and was always treated as maximally overdue, so offlineMonitor.ts
// alerted it as "offline" almost immediately after approval — before the
// agent even had a chance to start reporting. Falling back to
// approved_at gives a freshly-approved server the SAME grace window
// (expectedIntervalMinutes * missedThreshold) to send its first
// heartbeat that an already-reporting server gets between heartbeats. A
// server that is neither approved nor ever heartbeated (still 'pending')
// has no reference point at all and is still never "online" — correct,
// since offlineMonitor.ts already skips non-approved servers entirely.
//
// Any authenticated request counts as a signal (last_seen_at), not only
// POST /heartbeat: an agent whose heartbeat task is broken but whose
// events arrive is not offline.
export function isServerOnline(
  server: ServerRow,
  now: Date,
  expectedIntervalMinutes: number,
  missedThreshold: number,
): boolean {
  const signals = [server.last_seen_at, server.last_heartbeat_at, server.approved_at]
    .map((iso) => (iso ? Date.parse(iso) : Number.NaN))
    .filter((ms) => !Number.isNaN(ms));
  if (signals.length === 0) {
    return false;
  }
  const referenceMs = Math.max(...signals);
  const thresholdMs = expectedIntervalMinutes * missedThreshold * 60_000;
  return now.getTime() - referenceMs <= thresholdMs;
}

export type StatusConfig = Pick<
  AppConfig,
  | 'heartbeatExpectedIntervalMinutes'
  | 'heartbeatMissedThreshold'
  | 'backupOverdueHours'
  | 'workingHoursOfflineHours'
  | 'workingHoursBackupOverdueHours'
>;

// off-hours — сервер робочого часу мовчить не довше, ніж триває звичайне
// вимкнення на ніч чи вихідні: це не збій.
export type Connection = 'online' | 'off-hours' | 'offline';

export function connectionState(server: ServerRow, now: Date, config: StatusConfig): Connection {
  if (isServerOnline(server, now, config.heartbeatExpectedIntervalMinutes, config.heartbeatMissedThreshold)) {
    return 'online';
  }
  return server.server_profile === 'working-hours' && isServerOnline(server, now, config.workingHoursOfflineHours * 60, 1)
    ? 'off-hours'
    : 'offline';
}

// Скільки після ввімкнення чекати, поки BRAVO наздожене пропущену копію.
const CATCH_UP_MS = 2 * 3_600_000;

// «Прострочений бекап»: від останнього успішного прогону архівації (а
// якщо його ще не було — від підтвердження сервера) минуло більше порога.
// Сервер робочого часу, поки вимкнений, має власний поріг; увімкнений —
// звичайний, але доки не минув час на пропущену копію, діє той самий
// довший поріг.
export function isBackupOverdue(server: ServerRow, now: Date, config: StatusConfig): boolean {
  const reference = server.last_backup_ok_at ?? server.approved_at;
  if (server.status !== 'approved' || reference === null) {
    return false;
  }
  const olderThan = (hours: number): boolean => now.getTime() - Date.parse(reference) > hours * 3_600_000;
  if (server.server_profile !== 'working-hours') {
    return olderThan(config.backupOverdueHours);
  }
  if (connectionState(server, now, config) !== 'online') {
    return olderThan(config.workingHoursBackupOverdueHours);
  }
  const caughtUp = server.online_since === null || now.getTime() - Date.parse(server.online_since) >= CATCH_UP_MS;
  return olderThan(caughtUp ? config.backupOverdueHours : config.workingHoursBackupOverdueHours);
}
