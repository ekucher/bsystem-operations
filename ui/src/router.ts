import { useEffect, useState } from 'react';

// Маршрути живуть в адресі після «#»: посилання можна надіслати, «Назад» працює.
export const TABS = ['state', 'services', 'schedule', 'about', 'history'] as const;
export type TabId = (typeof TABS)[number];

export type Route =
  | { name: 'overview' }
  | { name: 'server'; id: string; tab: TabId }
  | { name: 'recovery'; id: string }
  | { name: 'org'; code: string }
  | { name: 'add'; serverId: string | null }
  | { name: 'status' | 'events' | 'alerts' | 'tags' | 'upgrade' | 'wall' }
  | { name: 'settings'; section: 'view' | 'alerts' };

export function parseRoute(hash: string): Route {
  const [, first = '', second = '', third = ''] = hash.split('?')[0].split('/');
  if (first === 'server' && second && third === 'recovery') return { name: 'recovery', id: decode(second) };
  if (first === 'server' && second) return { name: 'server', id: decode(second), tab: TABS.find((t) => t === third) ?? 'state' };
  if (first === 'org' && second) return { name: 'org', code: decode(second) };
  if (first === 'add') return { name: 'add', serverId: second ? decode(second) : null };
  if (first === 'settings') return { name: first, section: second === 'alerts' ? 'alerts' : 'view' };
  if (first === 'status' || first === 'events' || first === 'alerts' || first === 'tags' || first === 'upgrade' || first === 'wall') return { name: first };
  return { name: 'overview' };
}

// Зіпсований «%» в адресі не повинен ламати екран.
function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export const go = (hash: string): void => {
  window.location.hash = hash;
};

export function useRoute(): Route {
  const [hash, setHash] = useState(window.location.hash);
  useEffect(() => {
    const on = () => setHash(window.location.hash);
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return parseRoute(hash);
}
