// Відбір і порядок списку. Групи, причини й свіжість рахує API.
import { nightOf, plural, stamp } from './fmt';
import type { Acknowledgement, AttentionReason, HealthSummary, MonitorServer } from './types';

export const nameOf = (s: MonitorServer): string => s.institution_name ?? `Заклад ${s.institution_code}`;

export const activeAck = (s: MonitorServer): Acknowledgement | null => (s.acknowledgement?.active ? s.acknowledgement : null);

export const criticalKeys = (s: MonitorServer): string[] => s.attention.filter((a) => a.level === 'critical').map((a) => a.key);

export function byUrgency(a: MonitorServer, b: MonitorServer): number {
  const fresh = Number(a.copies.fresh) - Number(b.copies.fresh);
  if (fresh) return fresh;
  const critical = criticalKeys(b).length - criticalKeys(a).length;
  if (!a.copies.fresh) return (a.copies.localOkAt ?? '').localeCompare(b.copies.localOkAt ?? '') || critical;
  return critical || nameOf(a).localeCompare(nameOf(b), 'uk', { numeric: true });
}

const critical = (a: AttentionReason): boolean => a.level === 'critical';
const failedRun = (s: MonitorServer): AttentionReason | undefined => s.attention.find((a) => critical(a) && a.key.startsWith('backup:failed'));

// Свіжої копії вже немає: строк минув або її не було жодного разу.
export const copyOverdue = (s: MonitorServer): boolean => s.attention.some((a) => a.key === 'backup:overdue' || (a.key === 'backup:first' && critical(a)));

// Остання повна копія за віком ще свіжа, але пізніший запуск упав.
export const lastRunFailed = (s: MonitorServer): boolean => s.status === 'approved' && !s.copies.fresh && !!s.copies.localOkAt && !copyOverdue(s);
// …тієї самої ночі: смуга ночі каже «готово», а відповідь — «свіжої немає».
export function rerunFailed(s: MonitorServer): boolean {
  const at = failedRun(s)?.at;
  return lastRunFailed(s) && !!at && nightOf(at) === nightOf(s.copies.localOkAt!);
}
export const RERUN_TEXT = 'Копія за добу є, але останній запуск не вдався';

// Тексти складає API; тут — лише те, що залежить від сусідньої причини.
const plainText = (a: AttentionReason, s: MonitorServer): string =>
  a.key === 'backup:first' && failedRun(s) ? 'Жодної повної копії ще не було' : a.text;

// Рядок під «Свіжа копія є»: чому записи в журналі не є приводом діяти.
export function healthLine({ at, passed, total, logWarnings, usualLogWarnings }: HealthSummary): string {
  const text = `Перевірка стану ${stamp(at)}: пройдено ${passed} з ${total}.`;
  if (!logWarnings) return text;
  const usual = usualLogWarnings !== null && logWarnings <= usualLogWarnings;
  const compared = usual ? ', як зазвичай' : usualLogWarnings ? ` (зазвичай ${usualLogWarnings})` : '';
  return `${text} У журналі сервера ${plural(logWarnings, 'попередження', 'попередження', 'попереджень')}${compared}; їхнього змісту Монітор не отримує.${usual ? ' Терміново робити нічого не треба.' : ''}`;
}

// Усі причини, спершу ті, що кажуть про брак копії.
export function allReasons(s: MonitorServer): AttentionReason[] {
  const rank = (a: AttentionReason): number => (!critical(a) ? 3 : a.key === 'backup:overdue' ? 0 : a.key === 'offline' || a.key.startsWith('backup:') ? 1 : 2);
  return s.attention.map((a) => ({ ...a, text: plainText(a, s) })).sort((a, b) => rank(a) - rank(b));
}

// Прострочення ховаємо лише за збоєм створення копії. Втрата зв'язку чи інша помилка
// могла статися пізніше й браку копії не пояснює.
export function shownReasons(s: MonitorServer): AttentionReason[] {
  const all = allReasons(s);
  return failedRun(s) ? all.filter((a) => a.key !== 'backup:overdue') : all;
}

// Огляд збирає сервери за тим, що з ними сталося. Порядок — і секцій, і вибору
// головної причини: нижча часто лише наслідок вищої.
export const KINDS = [
  { key: 'urgent', title: 'Терміново', note: 'спершу ці: відкрийте сервер і зробіть, як там написано' },
  { key: 'key', title: 'Сервер не може підключитися', note: 'він не забрав ключ: видайте новий' },
  { key: 'offline', title: "Немає зв'язку", note: 'сервер не надсилає даних: чи ввімкнений він і чи є там інтернет' },
  { key: 'service', title: 'Зупинено службу', note: 'програма в закладі може не працювати' },
  { key: 'backup', title: 'Проблема з резервною копією', note: 'свіжої повної копії немає або останній запуск не вдався' },
  { key: 'maintenance', title: 'Збій обслуговування', note: 'відкрийте сервер, там написано, що робити' },
  { key: 'offsite', title: 'Копія не потрапила в Хмару чи на інший диск', note: 'перевірте місце, куди сервер передає копії' },
  { key: 'other', title: 'Інші збої', note: 'відкрийте сервер, там написано, що робити' },
] as const;
export type Kind = (typeof KINDS)[number]['key'];

function kindOf(reason: AttentionReason): Kind {
  if (reason.action?.startsWith('Терміново')) return 'urgent';
  const prefix = reason.key.split(':')[0];
  return KINDS.find(({ key }) => key === (prefix === 'baza' ? 'offsite' : prefix))?.key ?? 'other';
}

// Головна причина, друга серйозна іншого виду й кількість решти.
export function mainProblem(s: MonitorServer): { kind: Kind; reasons: AttentionReason[]; more: number } {
  const rank = (a: AttentionReason): number => (critical(a) ? 0 : KINDS.length) + KINDS.findIndex(({ key }) => key === kindOf(a));
  const all = shownReasons(s).sort((a, b) => rank(a) - rank(b));
  // Вік копії рядок показує поруч: для мовчазного сервера він не окрема проблема.
  const silent = all.some((a) => critical(a) && a.key === 'offline');
  const list = all.filter((a) => !(silent && ['backup:overdue', 'backup:first'].includes(a.key)));
  if (!list.length) return { kind: 'other', reasons: [], more: 0 };
  const kind = kindOf(list[0]);
  // «Інше» критичне — здебільшого перевірка стану, що повторює вже назване.
  const second = list.slice(1).find((a) => critical(a) && (kindOf(a) === 'urgent' || ![kind, 'other'].includes(kindOf(a))));
  const reasons = second ? [list[0], second] : [list[0]];
  return { kind, reasons, more: list.length - reasons.length };
}

const plain = (text: string): string => text.toLocaleLowerCase('uk').replace(/[’ʼ`]/g, "'");

// Слова назви можна писати в будь-якому порядку й не повністю.
export function matchesInstitution(s: MonitorServer, name: string, code: string): boolean {
  const known = plain(nameOf(s));
  return plain(name).split(/\s+/).every((word) => known.includes(word)) && s.institution_code.includes(code.trim());
}

export function matches(s: MonitorServer, query: string): boolean {
  const q = query.trim().toLocaleLowerCase('uk');
  return !q || `${nameOf(s)} ${s.institution_code} ${s.hostname} ${s.tags.map((t) => t.name).join(' ')}`.toLocaleLowerCase('uk').includes(q);
}
