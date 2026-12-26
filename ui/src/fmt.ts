// Форматування часу й чисел. Час показуємо київський, як і готові тексти API.
const parts = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
function kyiv(iso: string | number): Record<string, string> {
  return Object.fromEntries(parts.formatToParts(new Date(iso)).map((p) => [p.type, p.value]));
}

export const year = (iso: string | number): string => kyiv(iso).year;
export const time = (iso: string | number): string => {
  const d = kyiv(iso);
  return `${d.hour}:${d.minute}`;
};
export const dayMonth = (iso: string | number): string => {
  const d = kyiv(iso);
  return `${d.day}.${d.month}`;
};
export const date = (iso: string | number): string => `${dayMonth(iso)}.${year(iso)}`;
export const stamp = (iso: string | number): string => `${dayMonth(iso)}, ${time(iso)}`;
// Текст уже називає цей час («немає свіжих даних з 23.12, 23:56»): удруге його
// не показуємо. Торішню дату сервер пише з роком.
export const namesTime = (text: string, iso: string): boolean => text.replace(/(\d\d\.\d\d)\.\d{4}/g, '$1').includes(stamp(iso));

// Ніч — дата за Києвом мінус 12 годин, як в API.
const dateBefore = (iso: string | number, hour: number): string => {
  const d = kyiv(iso);
  return new Date(Date.UTC(Number(d.year), Number(d.month) - 1, Number(d.day) - (Number(d.hour) < hour ? 1 : 0))).toISOString().slice(0, 10);
};
export const nightOf = (iso: string | number): string => dateBefore(iso, 12);
// До 08:00 ранку результату ночі ще чекають.
export const nightAwaited = (night: string, now = Date.now()): boolean => dateBefore(now, 8) <= night;

// Момент «о hour:00 за Києвом» через days днів.
export function kyivAt(days: number, hour: number, now = Date.now()): Date {
  const d = kyiv(now);
  const wall = Date.UTC(Number(d.year), Number(d.month) - 1, Number(d.day) + days, hour);
  const p = kyiv(wall);
  const offset = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute)) - wall;
  return new Date(wall - offset);
}

export function age(iso: string, now = Date.now()): string {
  const min = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (min < 60) return `${min} хв`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} год`;
  const d = Math.floor(h / 24);
  const rest = h % 24;
  return rest ? `${plural(d, 'день', 'дні', 'днів')} ${rest} год` : plural(d, 'день', 'дні', 'днів');
}

// «Файл бази…» після двокрапки — «файл бази…»; SFTP, BRAVO і Windows лишаються.
export const lowerFirst = (text: string): string => text.replace(/^[А-ЯІЇЄҐ](?=[а-яіїєґ'’ ])/, (letter) => letter.toLowerCase());

export function size(bytes: number): string {
  const gb = bytes / 1024 ** 3;
  const [value, unit] = gb >= 1000 ? [gb / 1024, 'ТБ'] : gb >= 1 ? [gb, 'ГБ'] : [bytes / 1024 ** 2, 'МБ'];
  return `${value.toLocaleString('uk-UA', { maximumFractionDigits: value < 10 ? 1 : 0 })} ${unit}`;
}

export function form(n: number, one: string, few: string, many: string): string {
  const a = n % 10;
  const b = n % 100;
  if (a === 1 && b !== 11) return one;
  if (a >= 2 && a <= 4 && (b < 12 || b > 14)) return few;
  return many;
}
export const plural = (n: number, one: string, few: string, many: string): string => `${n} ${form(n, one, few, many)}`;

// «ніч 25→26.12»
export function nightLabel(date: string): string {
  const a = new Date(`${date}T12:00:00Z`);
  const b = new Date(a.getTime() + 86_400_000);
  const p = (n: number) => String(n).padStart(2, '0');
  const from = a.getUTCMonth() === b.getUTCMonth() ? p(a.getUTCDate()) : `${p(a.getUTCDate())}.${p(a.getUTCMonth() + 1)}`;
  return `доба ${from}→${p(b.getUTCDate())}.${p(b.getUTCMonth() + 1)}`;
}
export const nightShort = (date: string): string => `${date.slice(8, 10)}.${date.slice(5, 7)}`;
