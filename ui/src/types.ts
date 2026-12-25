export type ProductType = 'LIMS' | 'VETOFFICE';
export type ServerStatus = 'pending' | 'approved' | 'revoked';
export type EventCategory = 'backup' | 'maintenance' | 'health';
export type Severity = 'SUCCESS' | 'WARNING' | 'ERROR' | 'CRITICAL';
export type ServiceRunState = 'running' | 'stopped' | 'unknown';
export type UserRole = 'admin' | 'viewer';

export interface ServiceStatusEntry {
  name: string;
  status: ServiceRunState;
  // Немає — агент не повідомив тип запуску.
  startMode?: 'Automatic' | 'Manual' | 'Disabled';
}

// Опційна структура всередині EventPayload.details.stages — надсилається
// BRAVO.Archive (Write-BRAVOArchiveStep: OK/SKIPPED/WARNING/ERROR) і
// BRAVO.Maintenance (BRAVOMaintenanceStepLog: OK/SKIPPED/WARN/FAIL) —
// два різні словники статусів, не уніфіковані на боці агента. Не є
// частиною EventRequest-схеми API (details лишається довільним record).
export interface EventStage {
  name: string;
  status: 'OK' | 'SKIPPED' | 'WARNING' | 'ERROR' | 'WARN' | 'FAIL';
  details?: string | null;
  durationMs?: number | null;
}

const EVENT_STAGE_STATUSES: readonly string[] = ['OK', 'SKIPPED', 'WARNING', 'ERROR', 'WARN', 'FAIL'];

// Runtime guard for `details.stages` entries: this JSON blob comes from a
// third-party agent (BRAVO.Archive/Maintenance) over HTTP, not from a
// schema the UI controls, so a malformed or future-shaped entry (missing
// `name`/`status`, non-object array elements, unexpected status strings)
// must be filtered out here rather than crash the page downstream.
export function isEventStage(value: unknown): value is EventStage {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  if (typeof candidate.name !== 'string' || typeof candidate.status !== 'string') {
    return false;
  }
  if (!EVENT_STAGE_STATUSES.includes(candidate.status)) {
    return false;
  }
  if (candidate.details !== undefined && candidate.details !== null && typeof candidate.details !== 'string') {
    return false;
  }
  if (candidate.durationMs !== undefined && candidate.durationMs !== null && typeof candidate.durationMs !== 'number') {
    return false;
  }
  return true;
}

export interface EventPayload {
  message: string;
  component?: string;
  services?: ServiceStatusEntry[];
  details?: Record<string, unknown>;
}

// Ключі «останнього стану» сервера. bazaSync — окремо від backup, хоча
// агент надсилає обидва як category=backup (див. api/src/eventStream.ts).
export type StateKey = EventCategory | 'bazaSync';

export interface ServicesSnapshot {
  items: ServiceStatusEntry[];
  reportedAt: string;
}

export interface LatestCategoryStatus {
  severity: Severity;
  occurredAt: string;
  createdAt: string;
  payload: EventPayload;
}

export interface ServerSummary {
  id: string;
  institution_code: string;
  product_type: ProductType;
  hostname: string;
  status: ServerStatus;
  bravo_version: string | null;
  created_at: string;
  approved_at: string | null;
  last_seen_at: string | null;
  last_heartbeat_at: string | null;
  last_backup_ok_at: string | null;
  // Не null — ключ видано або дозволено забрати, але ще не використано.
  key_issue_until: string | null;
  // off-hours — сервер робочого часу вимкнено, це не збій.
  connection?: 'online' | 'off-hours' | 'offline';
  server_profile?: string | null;
  isOnline: boolean;
  backupOverdue: boolean;
  services: ServicesSnapshot | null;
  latestByCategory: Partial<Record<StateKey, LatestCategoryStatus>>;
}

export interface EventRow {
  id: number;
  server_id: string;
  category: string;
  severity: Severity;
  // Raw JSON string as stored — components parse it with JSON.parse
  // rather than the API pre-parsing every row in the (potentially
  // 1000-entry) timeline.
  payload: string;
  created_at: string;
  occurred_at: string | null;
  stream: string;
}

export interface ServerDetail {
  server: ServerSummary;
  latestByCategory: Partial<Record<StateKey, LatestCategoryStatus>>;
  backupOverdueHours: number;
  events: EventRow[];
}

export interface AuthUser {
  username: string;
  role: UserRole;
}

export type AlertChannelName = 'discord' | 'telegram' | 'slack' | 'teams' | 'viber';

export interface AlertChannelState {
  channel: AlertChannelName;
  configured: boolean;
  enabled: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
  // Від запуску API; null — ще не було.
  lastSuccessAt: string | null;
  lastFailure: { at: string; reason: DeliveryFailure; status: number | null } | null;
}

export type DeliveryFailure = 'timeout' | 'network' | 'rate_limited' | 'rejected' | 'no_superadmin' | 'bad_response';

export interface AlertTestResult {
  delivered: boolean;
  reason?: DeliveryFailure;
  status?: number | null;
}
