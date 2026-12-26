import type { IconTier } from './icons';
import type { ServerStatus, ServiceStatusEntry, Severity, StateKey } from './types';

// Дашборд призначений для операторів — увесь текст, що потрапляє на
// екран (не лише статичні написи, а й значення enum-полів з бекенду),
// має бути українською.

export const CATEGORY_LABELS: Record<StateKey, string> = {
  backup: 'Резервне копіювання',
  maintenance: 'Обслуговування',
  health: 'Перевірка стану',
  bazaSync: 'Синхронізація BAZA',
};

const ALL_CATEGORY_LABELS: Record<string, string> = {
  ...CATEGORY_LABELS,
  heartbeat: 'сигнал життя',
  // Потоки подій API (events.stream), що відрізняються від категорії.
  baza_sync: CATEGORY_LABELS.bazaSync,
  backup_notice: 'Сповіщення архівації',
  other: 'Нерозпізнана подія',
};

export function categoryLabel(category: string): string {
  return ALL_CATEGORY_LABELS[category] ?? category;
}

// Нерозпізнана — від новішого Toolkit; її категорію показано як є.
export function eventLabel(event: { stream?: string; category: string }): string {
  const label = categoryLabel(event.stream ?? event.category);
  return event.stream === 'other' ? `${label} (${event.category})` : label;
}

const SERVER_STATUS_LABELS: Record<ServerStatus, string> = {
  pending: 'очікує підтвердження',
  approved: 'підтверджено',
  revoked: 'відкликано',
};

export function serverStatusLabel(status: string): string {
  return SERVER_STATUS_LABELS[status as ServerStatus] ?? status;
}

const SEVERITY_LABELS: Record<Severity, string> = {
  SUCCESS: 'успішно',
  WARNING: 'попередження',
  ERROR: 'помилка',
  CRITICAL: 'критично',
};

export function severityLabel(severity: string | undefined): string {
  if (!severity) {
    return '—';
  }
  return SEVERITY_LABELS[severity as Severity] ?? severity;
}

const STAGE_STATUS_LABELS: Record<string, string> = {
  OK: 'ок',
  SKIPPED: 'пропущено',
  WARNING: 'попередження',
  WARN: 'попередження',
  ERROR: 'помилка',
  FAIL: 'помилка',
};

export function stageStatusLabel(status: string): string {
  return STAGE_STATUS_LABELS[status] ?? status;
}

export function onlineLabel(isOnline: boolean): string {
  return isOnline ? "на зв'язку" : "немає зв'язку";
}

export const OFF_HOURS_LABEL = 'вимкнено, сервер робочого часу';

export function serverProfileLabel(profile: string | null | undefined): string {
  return profile === 'working-hours' ? 'робочого часу' : 'цілодобовий';
}

export const NEVER_HEARTBEAT_LABEL = 'ще не було сигналу';

export function serviceStateLabel({ status, startMode }: ServiceStatusEntry): string {
  switch (status) {
    case 'running':
      return 'працює';
    case 'stopped':
      if (startMode === 'Disabled') {
        return 'вимкнено навмисно';
      }
      return startMode ? 'зупинена' : 'зупинена, тип запуску невідомий';
    default:
      return 'невідомо';
  }
}

// Disabled — так адміністратор позначає службу, яка працювати не має.
// Без типу запуску тривоги немає, лише попередження: причина невідома.
export function serviceStateTier({ status, startMode }: ServiceStatusEntry): IconTier {
  if (status === 'running') {
    return 'success';
  }
  // Невідомий стан не є справним.
  if (status !== 'stopped') {
    return 'warning';
  }
  if (startMode === 'Disabled') {
    return 'pending';
  }
  return startMode ? 'critical' : 'warning';
}

// Component-теги, які реальні агенти (BRAVO.Archive/Maintenance/Health)
// зараз надсилають у payload.component — довільний рядок з боку агента,
// тому невідомі значення показуємо як є, а не приховуємо.
const COMPONENT_LABELS: Record<string, string> = {
  Archive: 'Архів',
  Maintenance: 'Обслуговування',
  Health: 'Стан',
};

export function componentLabel(component: string): string {
  return COMPONENT_LABELS[component] ?? component;
}

// IconTier (success/warning/critical/skipped/pending — 5 форм іконок) і
// CSS-класи пігулок (success/warning/critical/neutral/offline — 5
// кольорових варіантів) навмисно різні набори: 'skipped' і 'pending'
// мають власну форму іконки, але обидва рендеряться нейтральним сірим
// пігулки. 'offline' — окремий колір без відповідної форми іконки
// (позначається через onlineTier/isOnline напряму, не через цю функцію).
export function pillClassForTier(tier: IconTier): string {
  switch (tier) {
    case 'success':
      return 'success';
    case 'warning':
      return 'warning';
    case 'critical':
      return 'critical';
    default:
      return 'neutral';
  }
}

// Іконка бейджа кодує той самий статус, що й колір/текст — оператор, що
// сканує багато рядків, розпізнає форму швидше за текст.
export function severityTier(severity: string | undefined): IconTier {
  switch (severity) {
    case 'SUCCESS':
      return 'success';
    case 'WARNING':
      return 'warning';
    case 'ERROR':
    case 'CRITICAL':
      return 'critical';
    default:
      return 'pending';
  }
}

export function stageTier(status: string): IconTier {
  switch (status) {
    case 'OK':
      return 'success';
    case 'WARNING':
    case 'WARN':
      return 'warning';
    case 'ERROR':
    case 'FAIL':
      return 'critical';
    case 'SKIPPED':
      return 'skipped';
    default:
      return 'pending';
  }
}

export function serverStatusTier(status: string): IconTier {
  switch (status) {
    case 'approved':
      return 'success';
    case 'revoked':
      return 'skipped';
    default:
      return 'pending';
  }
}

// "очікує підтвердження" (pending) навмисно жовта, а не нейтральна сіра
// (як інші 'pending'-тьєри) — це стан, що потребує дії адміністратора,
// тож має впадати в очі так само, як інші попередження.
export function serverStatusPillClass(status: string): string {
  const tier = serverStatusTier(status);
  return tier === 'pending' ? 'warning' : pillClassForTier(tier);
}

export function onlineTier(isOnline: boolean): IconTier {
  return isOnline ? 'success' : 'skipped';
}

// Розпізнані поля EventPayload.details (поза stages) — з відомим,
// людяним лейблом рендеряться як список "мітка: значення"; усе інше
// (майбутні поля агента, яких тут ще немає) лишається сирим JSON, щоб
// нічого не губилось мовчки.
const KNOWN_DETAIL_LABELS: Record<string, string> = {
  issueCount: 'Проблем',
  okCount: 'Успішно',
  warnCount: 'Попереджень',
  errorCount: 'Помилок',
  skippedCount: 'Пропущено',
  failCount: 'Провалено',
  durationMs: 'Тривалість',
  generationId: 'ID копії',
  publishedComponentCount: 'Опубліковано компонентів',
  snapshotSetId: 'ID знімку',
  failedPath: 'Шлях помилки',
  isPrivilegeFailure: 'Помилка прав доступу',
  exitCode: 'Код завершення',
  status: 'Стан копії',
  runOutcome: 'Результат прогону',
  enabledComponentCount: 'Увімкнено компонентів',
  logWarningCount: 'Попереджень у журналі',
  minimumFreeSpaceGB: 'Потрібно вільного місця, ГБ',
  toolIntegrityShouldBlock: 'Порушено цілісність інструментів',
};

// Поля, які не показуються окремо: їхній зміст уже є в тексті проблем або
// в іншому полі.
export const SUMMARIZED_DETAILS = ['componentReasons', 'problems', 'components', 'syncBaza', 'earlyTermination', 'exitCodeName'];

// Коди — контракт BRAVO.ExitCodes у BRAVO-Toolkit.
const EXIT_CODE_LABELS: Record<number, string> = {
  0: 'успішно',
  10: 'успішно, але є попередження',
  20: 'пропущено: уже працює інший екземпляр',
  30: 'некоректна конфігурація',
  31: 'недоступні облікові дані',
  32: 'порушено цілісність інструментів',
  33: 'порушено цілісність комплекту BRAVO',
  34: 'послаблено налаштування безпеки',
  35: 'заблоковано відкат на старішу версію',
  36: 'бракує прав адміністратора',
  37: 'недоступне середовище виконання',
  40: 'не вдалося створити локальний архів',
  41: 'архів не пройшов перевірку цілісності',
  42: 'не збіглася контрольна сума архіву',
  43: 'не вдалося відновити дані',
  50: 'не вдалося передати копії на SFTP',
  51: 'не вдалося передати копії на мережеву папку',
  60: 'обслуговування завершилося з помилкою',
  70: 'перевірка стану виявила критичні проблеми',
  90: 'внутрішня помилка BRAVO',
};

export function exitCodeText(code: unknown): string | null {
  if (typeof code !== 'number') {
    return null;
  }
  const label = EXIT_CODE_LABELS[code];
  return label ? `${label} (код ${code})` : `код завершення ${code}`;
}

const GENERATION_STATUS_LABELS: Record<string, string> = {
  COMPLETE: 'повна',
  INCOMPLETE: 'неповна',
  FAILED: 'не створена',
};

// Слова Toolkit, яких на екрані не має бути. Лише для показу: сирі дані
// події не змінюються.
const TOOLKIT_TERMS: [RegExp, string][] = [
  [/Health-перевірки без issue/g, 'перевірки стану без проблем'],
  [/Health-перевірк(ою|ці|а|и|у)/g, 'перевірк$1 стану'],
  [/результат Health(?![-\w])/g, 'результат перевірки стану'],
  [/Post-backup [Hh]ealth/g, 'перевірка стану після копіювання'],
  [/без зведення generation/g, 'без підсумку копії'],
  [/старих backup generation/g, 'старих копій'],
];

export function humanTerms(text: string): string {
  const replaced = TOOLKIT_TERMS.reduce((result, [pattern, term]) => result.replace(pattern, term), text);
  // Заміна на початку рядка не повинна лишати малу літеру.
  return replaced !== text && !replaced.startsWith(text.charAt(0))
    ? replaced.charAt(0).toUpperCase() + replaced.slice(1)
    : replaced;
}

// Toolkit вставляє в текст події службові слова англійською.
export function humanMessage(message: string): string {
  return humanTerms(message)
    .replace(/^Generation (\S+): (COMPLETE|INCOMPLETE|FAILED)/, (_match, id: string, status: string) =>
      `Копія ${id}: ${GENERATION_STATUS_LABELS[status]}`)
    .replace(/\b(SUCCESS|WARNING|ERROR|CRITICAL)\b/g, (word) => severityLabel(word));
}

// Підсумок запуску в переліку подій: замість коду завершення — що саме не вдалося.
export function eventMessage(event: { message: string; reasons: string[]; severity: Severity }): string {
  const text = humanMessage(event.message);
  if (event.severity === 'SUCCESS') return text;
  const code = text.match(/,? ?код завершення (\d+)/);
  if (!code) return text;
  const why = event.reasons.length
    ? event.reasons[0] + (event.reasons.length > 1 ? ` (і ще ${event.reasons.length - 1})` : '')
    : EXIT_CODE_LABELS[Number(code[1])];
  if (!why) return text;
  return `${text.replace(code[0], '').replace(' ()', '')}. ${why.charAt(0).toUpperCase()}${why.slice(1)}`;
}

export function detailLabel(key: string): string | null {
  return KNOWN_DETAIL_LABELS[key] ?? null;
}

// Одна форма тривалості для етапів і полів деталей: «1 год 4 хв», «2 хв 5 с»,
// «41 с»; менше 10 с — з десятими («1,5 с»).
export function formatDuration(ms: unknown): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) {
    return '—';
  }
  const tenths = Math.round(ms / 100) / 10;
  if (tenths < 10) {
    return `${String(tenths).replace('.', ',')} с`;
  }
  const total = Math.round(ms / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const parts = hours > 0 ? [[hours, 'год'], [minutes, 'хв']] : [[minutes, 'хв'], [seconds, 'с']];
  return parts.filter(([value]) => value !== 0).map(([value, unit]) => `${value} ${unit}`).join(' ');
}

export function formatDetailValue(key: string, value: unknown): string {
  if (key === 'durationMs' && value !== null) {
    return formatDuration(value);
  }
  if (key === 'exitCode') {
    return exitCodeText(value) ?? String(value);
  }
  if (key === 'status' && typeof value === 'string') {
    return GENERATION_STATUS_LABELS[value] ?? value;
  }
  if (value === null) {
    return '—';
  }
  if (typeof value === 'boolean') {
    return value ? 'так' : 'ні';
  }
  return String(value);
}
