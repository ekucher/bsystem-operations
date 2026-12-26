// Теги закладу: відбір, збереження в адресі, обмеження. Тег належить коду закладу.
import type { MonitorServer } from './types';


export interface TagFilter { ids: string[]; mode: 'any' | 'all'; none: boolean }
export const NO_TAGS: TagFilter = { ids: [], mode: 'any', none: false };
export const isTagFilter = (f: TagFilter): boolean => f.ids.length > 0 || f.none;

export function matchesTags(s: MonitorServer, f: TagFilter): boolean {
  if (!isTagFilter(f)) return true;
  if (f.none && s.tags.length === 0) return true;
  if (f.ids.length === 0) return false;
  const has = (id: string) => s.tags.some((t) => t.id === id);
  return f.mode === 'all' ? f.ids.every(has) : f.ids.some(has);
}

export function readTagFilter(hash: string): TagFilter | null {
  const q = new URLSearchParams(hash.split('?')[1] ?? '');
  if (!q.has('tags') && !q.has('untagged')) return null;
  return { ids: (q.get('tags') ?? '').split(',').filter(Boolean), mode: q.get('mode') === 'all' ? 'all' : 'any', none: q.get('untagged') === '1' };
}

export function writeTagFilter(hash: string, f: TagFilter): string {
  const path = hash.split('?')[0] || '#/';
  // Решту параметрів адреси (період) не чіпаємо.
  const q = (hash.split('?')[1] ?? '').split('&').filter((x) => x && !/^(tags|mode|untagged)=/.test(x));
  if (f.ids.length) q.push(`tags=${f.ids.map(encodeURIComponent).join(',')}`);
  if (f.ids.length > 1 && f.mode === 'all') q.push('mode=all');
  if (f.none) q.push('untagged=1');
  return q.length ? `${path}?${q.join('&')}` : path;
}

export const TAG_LIMIT = 24;
export const TAGS_PER_INSTITUTION = 10;
export const sameName = (a: string, b: string): boolean => a.trim().toLocaleLowerCase('uk') === b.trim().toLocaleLowerCase('uk');
