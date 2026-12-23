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
    grouped.get(row.server_id)![key] = {
      severity: row.severity,
      occurredAt: row.occurred_at ?? row.created_at,
      createdAt: row.created_at,
      payload: parseEventPayload(row.payload),
    };
  }
  return grouped;
}

// «Прострочений бекап»: від останнього успішного прогону архівації (а
// якщо його ще не було — від підтвердження сервера) минуло більше порога.
export function isBackupOverdue(server: ServerRow, now: Date, overdueHours: number): boolean {
  if (server.status !== 'approved') {
    return false;
  }
  const reference = server.last_backup_ok_at ?? server.approved_at;
  return reference !== null && now.getTime() - Date.parse(reference) > overdueHours * 3_600_000;
}

// The API has no per-server heartbeat interval (agents don't report
// operationsReportingSettings.HeartbeatIntervalMinutes) — this uses a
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
// POST /heartbeat: BRAVO-Toolkit 5.3 registers no scheduled heartbeat, so
// judging by last_heartbeat_at alone would report every healthy server
// that delivers events as offline.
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
