import { exitCodeText, humanMessage, humanTerms, serviceStateLabel, serviceStateTier, stageStatusLabel, stageTier } from './labels';
import { formatShortTime } from './time';
import { isEventStage } from './types';
import type { EventPayload, LatestCategoryStatus, ServerSummary, StateKey } from './types';

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function objects(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
    : [];
}

// Текст самої події Toolkit узагальнений («Обслуговування завершено:
// ERROR», «Виявлено 2 проблем(и)…»), а конкретика лежить у details різних
// форм. Тут вона збирається в список рядків від конкретного до загального.
export function describeProblems(payload: EventPayload): string[] {
  const details = payload.details ?? {};
  const found: string[] = [];

  for (const reason of objects(details.componentReasons)) {
    const why = text(reason.reason) || text(reason.reasonCode);
    if (why) {
      found.push(text(reason.component) ? `${text(reason.component)}: ${why}` : why);
    }
  }
  if (Array.isArray(details.problems)) {
    found.push(...details.problems.map(text));
  }
  if (typeof details.components === 'object' && details.components !== null) {
    for (const [name, raw] of Object.entries(details.components)) {
      const component = raw as Record<string, unknown> | null;
      if (component && component.success === false) {
        found.push(`${name}: ${text(component.error) || text(component.status) || 'помилка'}`);
      }
    }
  }
  if (text(details.failedPath)) {
    found.push(
      `${details.isPrivilegeFailure === true ? 'Немає прав на' : 'Недоступний шлях'} ${text(details.failedPath)}`,
    );
  }

  const stages = Array.isArray(details.stages) ? (details.stages as unknown[]).filter(isEventStage) : [];
  const failed = stages.filter((stage) => stageTier(stage.status) === 'critical');
  const shown = failed.length > 0 ? failed : stages.filter((stage) => stageTier(stage.status) === 'warning');
  // componentReasons уже називає причину збою архіву компонента точніше,
  // ніж однойменний етап.
  const named = objects(details.componentReasons).map((reason) => text(reason.component));
  for (const stage of shown) {
    if (!named.some((component) => component && stage.name.endsWith(component))) {
      found.push(`${stage.name}: ${text(stage.details) || stageStatusLabel(stage.status)}`);
    }
  }

  const unique = [...new Set(found.filter(Boolean).map(humanTerms))];
  if (unique.length > 0) {
    return unique;
  }
  const byCode = exitCodeText(details.exitCode);
  return [byCode ?? humanMessage(payload.message)];
}

export interface AttentionReason {
  level: 'critical' | 'warning';
  text: string;
}

const STATE_NAMES: Record<StateKey, string> = {
  backup: 'Резервна копія',
  bazaSync: 'Синхронізація BAZA',
  maintenance: 'Обслуговування',
  health: 'Перевірка стану',
};

function stateReason(key: StateKey, entry: LatestCategoryStatus | undefined): AttentionReason | null {
  if (!entry || entry.severity === 'SUCCESS') {
    return null;
  }
  const problems = describeProblems(entry.payload);
  const more = problems.length > 1 ? ` (і ще ${problems.length - 1})` : '';
  return {
    level: entry.severity === 'WARNING' ? 'warning' : 'critical',
    text: `${STATE_NAMES[key]}: ${problems[0]}${more}`,
  };
}

// Скільки годин дані ще вважаються свіжими. BAZA тут немає: синхронізацію
// можна вимкнути.
export const HEALTH_STALE_HOURS = 26;
const MAINTENANCE_STALE_HOURS = 50;
const WORKING_HOURS_STALE_HOURS = 80;

export function staleAfterHours(server: ServerSummary, hours = HEALTH_STALE_HOURS): number {
  return server.server_profile === 'working-hours' ? WORKING_HOURS_STALE_HOURS : hours;
}

export function isOlderThan(value: string, hours: number): boolean {
  return Date.now() - Date.parse(value) > hours * 3_600_000;
}

// Лише для сервера, який зараз на зв'язку й підключений довше за поріг:
// мовчання пояснює «Немає зв'язку», а новий сервер ще не мав коли звітувати.
function staleDataReasons(server: ServerSummary): AttentionReason[] {
  if (!server.isOnline || !server.approved_at) {
    return [];
  }
  const reasons: AttentionReason[] = [];
  for (const [key, hours] of [['health', HEALTH_STALE_HOURS], ['maintenance', MAINTENANCE_STALE_HOURS]] as const) {
    const limit = staleAfterHours(server, hours);
    if (!isOlderThan(server.approved_at, limit)) {
      continue;
    }
    const entry = server.latestByCategory[key];
    if (!entry) {
      reasons.push({ level: 'warning', text: `${STATE_NAMES[key]}: ще не надходило` });
    } else if (isOlderThan(entry.occurredAt, limit)) {
      reasons.push({ level: 'warning', text: `${STATE_NAMES[key]}: немає свіжих даних з ${formatShortTime(entry.occurredAt)}` });
    }
  }
  return reasons;
}

export function attentionReasons(server: ServerSummary): AttentionReason[] {
  if (server.status === 'pending') {
    return [{ level: 'warning', text: 'Очікує підтвердження адміністратора' }];
  }
  if (server.status !== 'approved') {
    return [];
  }
  const reasons: AttentionReason[] = [];
  if (!server.isOnline && server.connection !== 'off-hours') {
    reasons.push({
      level: 'critical',
      text: server.last_seen_at
        ? `Немає зв'язку з ${formatShortTime(server.last_seen_at)}`
        : "Агент ще жодного разу не вийшов на зв'язок",
    });
  } else if (!server.last_seen_at && !server.key_issue_until) {
    reasons.push({ level: 'warning', text: 'Підтверджено, чекаємо на перший сигнал агента' });
  }
  if (server.key_issue_until) {
    const open = Date.parse(server.key_issue_until) > Date.now();
    reasons.push(
      open
        ? { level: 'warning', text: `Чекаємо, поки агент забере ключ (до ${formatShortTime(server.key_issue_until)})` }
        : { level: 'critical', text: 'Агент не забрав ключ вчасно: перевидайте ключ' },
    );
  }
  if (server.backupOverdue) {
    reasons.push({
      level: 'critical',
      text: server.last_backup_ok_at
        ? `Копію прострочено: остання успішна ${formatShortTime(server.last_backup_ok_at)}`
        : 'Копію прострочено: жодної успішної ще не було',
    });
  }
  for (const service of server.services?.items ?? []) {
    const tier = serviceStateTier(service);
    if (tier === 'critical' || tier === 'warning') {
      reasons.push({ level: tier, text: `Служба ${service.name}: ${serviceStateLabel(service)}` });
    }
  }
  for (const key of ['backup', 'maintenance', 'health', 'bazaSync'] as const) {
    const reason = stateReason(key, server.latestByCategory[key]);
    if (reason) {
      reasons.push(reason);
    }
  }
  reasons.push(...staleDataReasons(server));
  return reasons.sort((a, b) => Number(b.level === 'critical') - Number(a.level === 'critical'));
}

export function needsAttention(server: ServerSummary): boolean {
  return attentionReasons(server).some((reason) => reason.level === 'critical');
}

// Критичні — першими (більше причин — вище), далі попередження й нові
// сервери, далі справні; відкликані — в самому кінці.
export function compareByAttention(a: ServerSummary, b: ServerSummary): number {
  const rank = (server: ServerSummary): number => {
    if (server.status === 'revoked') {
      return -1;
    }
    const reasons = attentionReasons(server);
    return reasons.reduce((sum, reason) => sum + (reason.level === 'critical' ? 100 : 1), 0);
  };
  return rank(b) - rank(a) || a.hostname.localeCompare(b.hostname, 'uk');
}
