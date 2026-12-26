// Контейнер працює в UTC, а читачі — в Україні, тож пояс задано явно.
// Частини збираються вручну: роздільник дати й часу залежить від версії ICU.
const KYIV_TIME = new Intl.DateTimeFormat('uk-UA', {
  timeZone: 'Europe/Kyiv',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

// null — часу немає або його не розібрати (format() на такому кидає виняток,
// і черга каналу застрягла б).
export function kyivTime(iso: string | null): string | null {
  const ms = Date.parse(iso ?? '');
  if (Number.isNaN(ms)) {
    return null;
  }
  const parts = Object.fromEntries(KYIV_TIME.formatToParts(ms).map(({ type, value }) => [type, value]));
  return `${parts.day}.${parts.month}.${parts.year} ${parts.hour}:${parts.minute}`;
}

const KYIV_WALL = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Europe/Kyiv',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  minute: 'numeric',
  second: 'numeric',
  hourCycle: 'h23',
});
const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;

// Показання київського годинника як мілісекунди «ніби в UTC»: віднімати
// години від них можна, не думаючи про літній час.
export function kyivWall(ms: number): number {
  const p: Record<string, number> = {};
  for (const { type, value } of KYIV_WALL.formatToParts(ms)) {
    p[type] = Number(value);
  }
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}

// Навпаки. Восени одна година повторюється: береться ближча до near. Навесні
// однієї немає: час зсувається на годину вперед, як це робить Windows.
export function kyivWallToMs(wall: number, near = wall): number {
  const found = [3, 2].map((offset) => wall - offset * HOUR_MS).filter((ms) => kyivWall(ms) === wall);
  if (found.length === 0) {
    return wall - 2 * HOUR_MS;
  }
  return found.reduce((best, ms) => (Math.abs(ms - near) < Math.abs(best - near) ? ms : best));
}

const wallDate = (wall: number): string => new Date(wall).toISOString().slice(0, 10);
export const addDays = (date: string, days: number): string => wallDate(Date.parse(date) + days * DAY_MS);

// Ніч — дата початку прогону мінус 12 годин: 23:00, 02:00 і ранкове
// надолуження належать одній ночі.
export const nightOfWall = (wall: number): string => wallDate(wall - 12 * HOUR_MS);
export const nightOf = (ms: number): string => nightOfWall(kyivWall(ms));

// Ніч, яку огляд показує останньою: нова починається о 22:00.
export const latestNight = (now: Date): string => wallDate(kyivWall(now.getTime()) - 22 * HOUR_MS);
// До 08:00 наступного ранку результату ночі ще чекають.
export const isNightAwaited = (night: string, now: Date): boolean =>
  wallDate(kyivWall(now.getTime()) - 8 * HOUR_MS) <= night;
// Межа ночі — полудень за Києвом.
export const nightStartMs = (night: string): number => kyivWallToMs(Date.parse(night) + 12 * HOUR_MS);

// «23.12, 08:12»; дата з іншого року — з роком, інакше виглядала б недавньою.
export function shortKyivTime(iso: string, now: Date = new Date()): string {
  const full = kyivTime(iso);
  if (full === null) {
    return iso;
  }
  const [date, time] = full.split(' ');
  return `${date.slice(6) === kyivTime(now.toISOString())!.slice(6, 10) ? date.slice(0, 5) : date}, ${time}`;
}

// Найдавніша ніч, події якої ще точно не видалено.
export const oldestDetailedNight = (now: Date, retentionDays: number): string => addDays(nightOf(now.getTime() - retentionDays * DAY_MS), 1);
