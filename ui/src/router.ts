import { useEffect, useState } from 'react';

// Маршрути живуть в адресі після «#»: посилання можна надіслати, «Назад» працює.
export type Route =
  | { name: 'overview' }
  | { name: 'server'; id: string }
  | { name: 'alerts' };

export function parseRoute(hash: string): Route {
  const [, first = '', second = ''] = hash.split('?')[0].split('/');
  if (first === 'server' && second) return { name: 'server', id: decode(second) };
  if (first === 'alerts') return { name: 'alerts' };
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
