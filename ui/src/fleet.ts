// Відбір і порядок списку. Групи, причини й свіжість рахує API.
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

// «Свіжої копії немає» вже видно у відповіді та в колонці копії: у списку причин лише коли вона єдина.
export const shownReasons = (s: MonitorServer): AttentionReason[] => {
  const rest = s.attention.filter((a) => a.key !== 'backup:overdue');
  return rest.length ? rest : s.attention;
};

export function matches(s: MonitorServer, query: string): boolean {
  const q = query.trim().toLocaleLowerCase('uk');
  return !q || `${nameOf(s)} ${s.institution_code} ${s.hostname} ${s.tags.map((t) => t.name).join(' ')}`.toLocaleLowerCase('uk').includes(q);
}
