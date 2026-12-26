// Період огляду: ця ніч, 7 або 30 ночей, свій діапазон. Живе в адресі (?period=).
import { nightLabel, nightShort } from './fmt';

export const NIGHTS_LIMIT = 400;
export type Period = { kind: 'night' } | { kind: 'days'; n: 7 | 30 } | { kind: 'range'; from: string; to: string };
export const NIGHT: Period = { kind: 'night' };

// Дати ночей — без часу й поясів, тому рахуємо в UTC.
export const addDays = (key: string, n: number): string => new Date(Date.parse(`${key}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
export const daysBetween = (a: string, b: string): number => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
const isDate = (key: string): boolean => !Number.isNaN(Date.parse(`${key}T12:00:00Z`)) && addDays(key, 0) === key;

export function readPeriod(hash: string): Period | null {
  const value = new URLSearchParams(hash.split('?')[1] ?? '').get('period');
  if (!value) return null;
  if (value === '7' || value === '30') return { kind: 'days', n: Number(value) as 7 | 30 };
  const m = value.match(/^(\d{4}-\d\d-\d\d)\.\.(\d{4}-\d\d-\d\d)$/);
  if (!m || !isDate(m[1]) || !isDate(m[2]) || m[1] > m[2] || daysBetween(m[1], m[2]) >= NIGHTS_LIMIT) return null;
  return { kind: 'range', from: m[1], to: m[2] };
}

export function writePeriod(hash: string, p: Period): string {
  const [path, query = ''] = hash.split('?');
  const q = query.split('&').filter((x) => x && !x.startsWith('period='));
  if (p.kind === 'days') q.push(`period=${p.n}`);
  if (p.kind === 'range') q.push(`period=${p.from}..${p.to}`);
  return `${path || '#/'}${q.length ? `?${q.join('&')}` : ''}`;
}

// Параметри запиту ночей парку: '' — лише остання ніч.
export const periodQuery = (p: Period): string => (p.kind === 'night' ? '' : p.kind === 'days' ? `days=${p.n}` : `from=${p.from}&to=${p.to}`);

// Графік показує не менше 30 ночей: короткий період видно на їхньому тлі.
export function chartQuery(p: Period, latest: string): string {
  if (p.kind === 'days') return periodQuery(p);
  if (p.kind === 'night') return 'days=30';
  if (daysBetween(p.from, p.to) >= 6) return periodQuery(p);
  if (p.to > addDays(latest, -15)) return 'days=30';
  return `from=${addDays(p.to, -15)}&to=${addDays(p.to, 14)}`;
}

export function periodLabel(p: Period, from: string, to: string): string {
  // Без року період понад рік читався б як кілька тижнів.
  const year = (date: string) => (from.slice(0, 4) === to.slice(0, 4) ? '' : `.${date.slice(0, 4)}`);
  const span = from === to ? nightLabel(from) : `${nightShort(from)}${year(from)}–${nightShort(to)}${year(to)}`;
  return p.kind === 'night' ? `поточна доба · ${span.replace('доба ', '')}` : p.kind === 'days' ? `${p.n} діб · ${span}` : span;
}
