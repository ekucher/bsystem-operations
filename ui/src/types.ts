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
  // Підключено одноразовим кодом: новий ключ дає лише новий код.
  registered_by_code?: boolean;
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
  // Лише змінені поля.
  settings?: Record<string, unknown>;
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

// Групи сповіщень колег: /api/v1/admin/alert-groups.
export type AlertMessenger = 'telegram' | 'discord' | 'slack' | 'teams' | 'viber';
export type AlertLevel = 'errors' | 'warnings' | 'all';

export interface AlertGroupInput {
  name: string;
  enabled: boolean;
  messenger: AlertMessenger;
  // chat_id або назва вебхука з .env, ніколи не URL.
  address: string;
  level: AlertLevel;
  connection: boolean;
  // null — усі сервери.
  tagIds: string[] | null;
}

// updatedAt — зі знімка, з якого зроблено зміну: застарілий монітор відхиляє.
export type AlertGroupUpdate = AlertGroupInput & { updatedAt: string };

export interface AlertGroup extends AlertGroupInput {
  id: string;
  configured: boolean;
  sharedChannel: string | null;
  serverCount: number;
  updatedAt: string;
  updatedBy: string;
  lastSuccessAt: string | null;
  lastFailure: AlertChannelState['lastFailure'];
}

export interface AlertGroups {
  groups: AlertGroup[];
  available: { telegram: boolean; webhooks: { messenger: Exclude<AlertMessenger, 'telegram'>; name: string }[] };
  uncoveredServerIds: string[];
}

// ===== Монітор 1.1 (docs/monitor-1.1-api.md, api/src/monitorViews.ts) =====

export type Group = 'action' | 'review' | 'ok' | 'revoked';
export type Since = 'new' | 'ongoing' | 'resolved' | null;
export type NightOutcome = 'ok' | 'warning' | 'local_only' | 'partial' | 'failed';
export type NightState = NightOutcome | 'nodata' | 'pending';
export type CopyState = 'ok' | 'warning' | 'failed' | 'off' | 'unknown';
export type RunOutcome = 'ok' | 'warning' | 'error';
export type StageResult = RunOutcome | 'none' | 'off';
export type StageKey = 'backup' | 'offsite' | 'maintenance' | 'health';

export interface AttentionReason {
  key: string;
  level: 'critical' | 'warning';
  text: string;
  meaning?: string;
  action?: string;
  // Лише для «Подробиці для техпідтримки».
  tech?: string;
  at: string | null;
}

// Остання перевірка стану; null у числах — невідомо. usualLogWarnings — звичне
// число записів у журналі.
export interface HealthSummary {
  at: string;
  outcome: RunOutcome;
  passed: number;
  total: number;
  logWarnings: number | null;
  usualLogWarnings: number | null;
}

export interface Acknowledgement {
  kind: 'work' | 'planned';
  by: string;
  at: string;
  until: string;
  note: string | null;
  problemKeys: string[];
  active: boolean;
  // Коли взяті в роботу проблеми зникли: закрита позначка не оживає.
  closedAt: string | null;
  inactiveReason: 'expired' | 'new_problem' | 'resolved' | null;
  newProblemKeys: string[];
}

export interface Tag {
  id: string;
  name: string;
  color: number;
}

export interface Copies {
  localOkAt: string | null;
  fresh: boolean;
  sftp: { state: CopyState; at: string | null };
  smb: { state: CopyState; at: string | null };
  localOnly: boolean;
  parts: { published: number | null; enabled: number | null } | null;
}

export interface MonitorServer extends ServerSummary {
  institution_name: string | null;
  attention: AttentionReason[];
  group: Group;
  since: Since;
  acknowledgement: Acknowledgement | null;
  copies: Copies;
  failedNightsInRow: number;
  contact: Contact | null;
  // Відсутнє, доки API його не дає.
  maintenance?: { outcome: RunOutcome; startedAt: string | null; finishedAt: string; durationMs: number | null } | null;
  lastHealth?: HealthSummary | null;
  tags: Tag[];
}

export interface CommonCause {
  key: string;
  title: string;
  total: number;
  serverIds: string[];
  groupedServerIds: string[];
}

export interface FleetSummary {
  total: number;
  fresh: number;
  groups: Record<Group, number>;
  since: { new: number; ongoing: number; resolved: number };
  inWork: number;
  pending: number;
  silent: { silent: number; total: number } | null;
  commonCauses: CommonCause[];
  lastSignalAt: string | null;
  versions: { version: string | null; servers: number; notFresh: number }[];
}

export interface Overview {
  servers: MonitorServer[];
  summary: FleetSummary;
  tags: (Tag & { institutions: number })[];
  heartbeatExpectedIntervalMinutes: number;
  heartbeatMissedThreshold: number;
  backupOverdueHours: number;
}

export interface NightCounts {
  full: number;
  local: number;
  partial: number;
  failed: number;
  nodata: number;
  wait: number;
}

export interface FleetNights {
  from: string;
  to: string;
  latest: string;
  granularity: 'night' | 'week';
  detailsFrom: string;
  stages: Record<StageKey, { total: number; counts: Record<StageResult, number>; servers: Record<StageResult, string[]> }>;
  columns: { from: string; to: string; counts: NightCounts; total: number }[];
  servers: { serverId: string; cells: string; results: Record<StageKey, StageResult | null> }[];
}

export interface RunStage {
  // name і details — слова Toolkit, решта — для оператора.
  name: string;
  status: 'ok' | 'warning' | 'error' | 'skipped' | 'unknown';
  details: string | null;
  durationMs: number | null;
  title?: string;
  note?: string;
  meaning?: string;
  action?: string;
}

export interface Run {
  startedAt: string | null;
  finishedAt: string;
  durationMs: number | null;
  reasons: string[];
  tech?: string[];
  stages: RunStage[] | null;
}

export interface Contact {
  name: string;
  role: string | null;
  phone: string;
  hours: string | null;
  note: string | null;
  updatedAt: string;
  updatedBy: string;
}

export type ContactInput = Pick<Contact, 'name' | 'phone' | 'role' | 'hours' | 'note'>;

export interface BackupRun extends Run {
  outcome: NightOutcome;
  generationId: string | null;
  published: number | null;
  enabled: number | null;
  sftp: CopyState;
  smb: CopyState;
}

export interface MaintenanceRun extends Run {
  outcome: RunOutcome;
}

export interface NightCell {
  night: string;
  state: NightState;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  generationId: string | null;
  published: number | null;
  enabled: number | null;
  attempts: number;
  reason: string | null;
  sftp: CopyState;
  smb: CopyState;
  maintenance: RunOutcome | null;
  maintenanceDurationMs?: number | null;
  health: RunOutcome | null;
}

export interface Passport {
  receivedAt: string;
  windowsSupportEnd: string | null;
  os?: { name?: string; version?: string; build?: string; displayVersion?: string; edition?: string; server?: boolean; architecture?: string; installedAt?: string };
  lastBootAt?: string;
  utcOffsetMinutes?: number;
  powershell?: string;
  domainJoined?: boolean;
  hardware?: {
    manufacturer?: string; model?: string; virtual?: boolean;
    cpu?: { name?: string; sockets?: number; cores?: number; threads?: number };
    memoryTotalBytes?: number; memoryFreeBytes?: number;
  };
  volumes?: { name: string; fileSystem?: string; totalBytes: number; freeBytes: number; roles?: ('system' | 'data' | 'copies')[] }[];
  disks?: { model?: string; mediaType?: 'SSD' | 'HDD'; sizeBytes?: number; health?: 'healthy' | 'warning' | 'unhealthy'; predictFailure?: boolean }[];
  smartPredictFailure?: boolean;
  updates?: { lastInstalledAt?: string; pendingReboot?: boolean };
  events30d?: { unexpectedShutdowns?: number; blueScreens?: number; diskErrors?: number };
  ipv4?: string[];
}

export interface ServerCard {
  server: MonitorServer;
  // null — сервер ще не надсилав.
  passport?: Passport | null;
  lastBackup: BackupRun | null;
  lastAttempt: BackupRun | null;
  lastMaintenance: MaintenanceRun | null;
  lastMaintenanceOk: MaintenanceRun | null;
  nights: NightCell[];
  latestNight: string;
  backupOverdueHours: number;
}

export interface MonitorEvent {
  id: number;
  serverId: string;
  at: string;
  kind: 'backup' | 'baza' | 'maintenance' | 'health' | 'other';
  category: string;
  severity: Severity;
  title?: string;
  outcome?: RunOutcome | 'skipped';
  message: string;
  reasons: string[];
  tech?: string[];
  stages: RunStage[] | null;
  details: Record<string, unknown>;
}

export interface EventPage {
  events: MonitorEvent[];
  next: string | null;
}

// GET /admin/fleet/status: останній результат кожного етапу.
export type StatusState = RunOutcome | 'none';
export interface StatusCell extends Pick<AttentionReason, 'text' | 'meaning' | 'action' | 'tech' | 'at'> {
  // none — немає даних або вимкнено на цьому сервері.
  state: StatusState;
}
export interface ServerStatusRow {
  serverId: string;
  state: StatusState;
  lastSeenAt: string | null;
  // Ключі — columns[].key.
  cells: Record<string, StatusCell>;
  // Проблема, якій немає стовпця.
  other: StatusCell | null;
}
export interface FleetStatus {
  // hint — коротке пояснення стовпця.
  columns: { key: string; title: string; hint: string }[];
  servers: ServerStatusRow[];
}

export type ServiceState = 'running' | 'stopped' | 'disabled' | 'unknown';

export interface ServicesHistory {
  from: string;
  to: string;
  services: {
    name: string;
    state: ServiceState;
    startMode: string | null;
    reportedAt: string;
    since: string | null;
    knownFrom: string;
    spans: { from: string; to: string; state: ServiceState }[];
  }[];
  maintenance: { from: string; to: string }[];
}

export interface TaskRun {
  eventId: number;
  task: 'ARCHIV' | 'SyncBAZA' | 'MAINTENANCE' | 'HEALTH';
  startedAt: string | null;
  finishedAt: string;
  durationMs: number | null;
  result: RunOutcome | 'skipped';
  text: string;
}

export interface Runs {
  from: string;
  to: string;
  lastHeartbeatAt: string | null;
  runs: TaskRun[];
}

export interface HistoryEntry {
  at: string;
  kind: 'problem_started' | 'problem_ended' | 'note' | 'action';
  by: string | null;
  text: string;
}

export interface History {
  entries: HistoryEntry[];
  pastCase: { from: string; to: string; nights: number; reason: string | null; note: string | null } | null;
}

export interface Institution {
  code: string;
  name: string | null;
  contact: Contact | null;
  tags: Tag[];
  servers: MonitorServer[];
}

export interface Recovery {
  server: { id: string; hostname: string; institutionCode: string; institutionName: string | null };
  copies: {
    generationId: string;
    dataAt: string | null;
    finishedAt: string;
    published: number | null;
    enabled: number | null;
    sftp: CopyState;
    smb: CopyState;
  }[];
  lastFailedRun: { finishedAt: string; outcome: NightOutcome; reason: string | null } | null;
  baza: { component: string; localAt: string | null; sftpAt: string | null }[];
  contact: Contact | null;
}

export interface EnrollmentCode {
  id: string;
  status: 'active' | 'used' | 'expired' | 'revoked';
  institutionName: string;
  institutionCode: string;
  productType: ProductType;
  serverId: string | null;
  usedServerId: string | null;
  expiresAt: string;
}

export interface NotificationItem {
  id: number;
  serverId: string;
  institutionName: string | null;
  institutionCode: string;
  hostname: string;
  title: string;
  text: string;
  test: boolean;
  receivedAt: string;
  status: 'pending' | 'delivered' | 'partial' | 'failed' | 'stored';
  deliveries: { channel: string; groupName: string | null; status: 'pending' | 'delivered' | 'failed' | 'skipped'; reason: string | null }[];
}
