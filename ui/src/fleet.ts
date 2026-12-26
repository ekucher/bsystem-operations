// Відбір і порядок списку. Групи, причини й свіжість рахує API.
import { nightOf, stamp } from './fmt';
import type { Acknowledgement, AttentionReason, MonitorServer } from './types';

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
export const RERUN_TEXT = 'Копія за ніч є, але останній запуск не вдався';

// Кілька відомих текстів простішими словами; решту показуємо, як надіслав API.
function plainText(a: AttentionReason, s: MonitorServer): string {
  if (a.key === 'first-signal') return 'Сервер підтверджено, чекаємо від нього першого сигналу';
  if (a.key === 'key:waiting') return `Сервер ще не отримав новий ключ. Він забере його сам${a.at ? ` до ${stamp(a.at)}` : ''}, робити нічого не треба`;
  if (a.key === 'key:expired') return 'Сервер вчасно не забрав новий ключ: перевидайте ключ';
  if (a.key === 'backup:first' && failedRun(s)) return 'Жодної повної копії ще не було';
  return a.text;
}

// Усі причини, спершу ті, що кажуть про брак копії.
export function allReasons(s: MonitorServer): AttentionReason[] {
  const rank = (a: AttentionReason): number => (!critical(a) ? 3 : a.key === 'backup:overdue' ? 0 : a.key === 'offline' || a.key.startsWith('backup:') ? 1 : 2);
  return s.attention.map((a) => ({ ...a, text: plainText(a, s) })).sort((a, b) => rank(a) - rank(b));
}

// Прострочення ховаємо лише за іншою критичною причиною, яка вже пояснює, чому копії немає.
export function shownReasons(s: MonitorServer): AttentionReason[] {
  const all = allReasons(s);
  const explained = all.some((a) => critical(a) && a.key !== 'backup:overdue' && (a.key === 'offline' || a.key.startsWith('backup:')));
  return explained ? all.filter((a) => a.key !== 'backup:overdue') : all;
}

export function matches(s: MonitorServer, query: string): boolean {
  const q = query.trim().toLocaleLowerCase('uk');
  return !q || `${nameOf(s)} ${s.institution_code} ${s.hostname} ${s.tags.map((t) => t.name).join(' ')}`.toLocaleLowerCase('uk').includes(q);
}
