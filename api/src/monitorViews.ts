import type { ProductType } from './schemas.js';

// Відповіді монітора 1.1. Приклади й правила — docs/monitor-1.1-api.md.

export interface AttentionReason {
  // Сталий ключ проблеми: за ним діє «Взяти в роботу».
  key: string;
  level: 'critical' | 'warning';
  text: string;
  // Що це означає і що робити; немає — сказати нічого.
  meaning?: string;
  action?: string;
  // Коди, назви кроків Toolkit і шляхи: лише для техпідтримки.
  tech?: string;
  at: string | null;
}

export type Group = 'action' | 'review' | 'ok' | 'revoked';
// Порівняно зі станом 24 години тому.
export type Since = 'new' | 'ongoing' | 'resolved' | null;

export type NightOutcome = 'ok' | 'warning' | 'local_only' | 'partial' | 'failed';
export type NightState = NightOutcome | 'nodata' | 'pending';
// unknown — з подій не видно; ніколи не показувати як успіх.
export type CopyState = 'ok' | 'warning' | 'failed' | 'off' | 'unknown';
export type RunOutcome = 'ok' | 'warning' | 'error';
// none — ще немає результату або немає даних; off — не очікується.
export type StageResult = RunOutcome | 'none' | 'off';
export type StageKey = 'backup' | 'offsite' | 'maintenance' | 'health';

export interface CopyPlace {
  // Результат останнього прогону; at — коли туди востаннє передано копію.
  state: CopyState;
  at: string | null;
}

export interface CopiesView {
  localOkAt: string | null;
  fresh: boolean;
  sftp: CopyPlace;
  smb: CopyPlace;
  // «Копія лише на цьому сервері»: копіювання поза сервер вимкнено.
  localOnly: boolean;
  parts: { published: number | null; enabled: number | null } | null;
}

// problemKeys — що взяли в роботу; проблема, яка зникла й повернулася, — нова.
export interface AcknowledgementView {
  kind: 'work' | 'planned';
  by: string;
  at: string;
  until: string;
  note: string | null;
  problemKeys: string[];
  active: boolean;
  // Коли всі взяті в роботу проблеми зникли; позначка вже не оживе.
  closedAt: string | null;
  // null — діє.
  inactiveReason: 'expired' | 'new_problem' | 'resolved' | null;
  newProblemKeys: string[];
}

export interface ContactView {
  name: string;
  role: string | null;
  phone: string;
  hours: string | null;
  note: string | null;
  updatedAt: string;
  updatedBy: string;
}

export interface TagView {
  id: string;
  name: string;
  color: number;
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
  maintenanceDurationMs: number | null;
  health: RunOutcome | null;
}

// Останнє обслуговування, крім пропущених запусків; null у часі — невідомо.
export interface MaintenanceSummary {
  outcome: RunOutcome;
  startedAt: string | null;
  finishedAt: string;
  durationMs: number | null;
}

export interface StageView {
  name: string;
  status: 'ok' | 'warning' | 'error' | 'skipped' | 'unknown';
  details: string | null;
  durationMs: number | null;
  // name і details — від Toolkit, для техпідтримки; решта — для оператора.
  title?: string;
  // Пояснення поруч із назвою: чому пропущено або що саме не так.
  note?: string;
  // Для кроку зі збоєм або зауваженням.
  meaning?: string;
  action?: string;
}

// Остання перевірка стану, крім пропущених.
export interface HealthSummary {
  at: string;
  outcome: RunOutcome;
  passed: number;
  total: number;
  // null — сервер не назвав.
  logWarnings: number | null;
  // Звичне число (attention.ts, healthLog); null — порівняти ні з чим.
  usualLogWarnings: number | null;
}

export interface RunView {
  // null — подію вже видалено (старша за строк зберігання).
  eventId: number | null;
  startedAt: string | null;
  finishedAt: string;
  durationMs: number | null;
  reasons: string[];
  // Для техпідтримки; без проблем — порожньо.
  tech?: string[];
  stages: StageView[] | null;
}
export interface BackupRunView extends RunView {
  outcome: NightOutcome;
  generationId: string | null;
  published: number | null;
  enabled: number | null;
  sftp: CopyState;
  smb: CopyState;
}
export interface MaintenanceRunView extends RunView {
  outcome: RunOutcome;
}

export interface CommonCause {
  key: string;
  title: string;
  // Скільки серверів могли мати цю проблему (знаменник).
  total: number;
  serverIds: string[];
  // Без інших критичних проблем: лише їх можна згорнути в одну картку.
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

export interface NightCounts {
  full: number;
  local: number;
  partial: number;
  failed: number;
  nodata: number;
  wait: number;
}

export interface FleetNightsView {
  from: string;
  to: string;
  latest: string;
  granularity: 'night' | 'week';
  // Подробиці (етапи, події) є лише від цієї ночі.
  detailsFrom: string;
  stages: Record<StageKey, { total: number; counts: Record<StageResult, number>; servers: Record<StageResult, string[]> }>;
  columns: { from: string; to: string; counts: NightCounts; total: number }[];
  servers: { serverId: string; cells: string; results: Record<StageKey, StageResult | null> }[];
}

export interface EventView {
  id: number;
  serverId: string;
  at: string;
  receivedAt: string;
  kind: 'backup' | 'baza' | 'maintenance' | 'health' | 'other';
  category: string;
  severity: string;
  // Рядок стрічки: успіх — що зроблено, решта — назва причини.
  title?: string;
  // Результат для людини: перевірка стану, у якій усе пройдено, — ok, хоч
  // severity і WARNING.
  outcome?: RunOutcome | 'skipped';
  message: string;
  reasons: string[];
  tech?: string[];
  stages: StageView[] | null;
  details: Record<string, unknown>;
}
export interface EventPageView {
  events: EventView[];
  next: string | null;
}

// Екран «Стан серверів»: по одному результату на етап.
// none — даних немає або етап на цьому сервері вимкнено.
export type StatusState = RunOutcome | 'none';
export type StatusColumn = 'backup' | 'sftp' | 'smb' | 'baza' | 'services' | 'disk' | 'repair' | 'fileSize' | 'ids' | 'logs' | 'connection';
export interface StatusCell extends Pick<AttentionReason, 'text' | 'meaning' | 'action' | 'tech' | 'at'> {
  state: StatusState;
}
export interface ServerStatusRow {
  serverId: string;
  // Найгірший із кружечків.
  state: StatusState;
  lastSeenAt: string | null;
  cells: Record<StatusColumn, StatusCell>;
  // Проблема з картки сервера, якій немає окремого стовпця.
  other: StatusCell | null;
}
export interface FleetStatusView {
  // hint — коротке пояснення стовпця.
  columns: { key: StatusColumn; title: string; hint: string }[];
  servers: ServerStatusRow[];
}

export type ServiceState = 'running' | 'stopped' | 'disabled' | 'unknown';
export interface ServiceHistoryView {
  name: string;
  state: ServiceState;
  startMode: string | null;
  reportedAt: string;
  // null — стан не змінювався, відколи є дані; тоді діє knownFrom.
  since: string | null;
  knownFrom: string;
  spans: { from: string; to: string; state: ServiceState }[];
}

export interface TaskRunView {
  eventId: number;
  task: 'ARCHIV' | 'SyncBAZA' | 'MAINTENANCE' | 'HEALTH';
  startedAt: string | null;
  finishedAt: string;
  durationMs: number | null;
  result: RunOutcome | 'skipped';
  text: string;
}

export interface HistoryEntry {
  at: string;
  kind: 'problem_started' | 'problem_ended' | 'note' | 'action';
  by: string | null;
  text: string;
}
export interface HistoryView {
  entries: HistoryEntry[];
  // Попередній випадок із тією самою причиною.
  pastCase: { from: string; to: string; nights: number; reason: string | null; note: string | null } | null;
}

export interface RecoveryCopy {
  generationId: string;
  dataAt: string | null;
  finishedAt: string;
  published: number | null;
  enabled: number | null;
  sftp: CopyState;
  smb: CopyState;
}
export interface RecoveryView {
  server: { id: string; hostname: string; institutionCode: string; institutionName: string | null; productType: ProductType };
  copies: RecoveryCopy[];
  // Пізніший за найновішу повну копію прогін, що її не дав.
  lastFailedRun: { finishedAt: string; outcome: NightOutcome; reason: string | null } | null;
  baza: { component: string; localAt: string | null; sftpAt: string | null }[];
  contact: ContactView | null;
}
