import { useCallback, useEffect, useLayoutEffect, useState } from 'react';

export type Theme = 'light' | 'dark';

const STORAGE_KEY = 'bsystem-ops-theme';

function systemPrefersDark(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
}

function readStoredTheme(): Theme | null {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return stored === 'light' || stored === 'dark' ? stored : null;
  } catch {
    return null;
  }
}

// Явний вибір оператора (localStorage) переважає системну тему; якщо
// оператор ще не перемикав тему вручну, стежимо за prefers-color-scheme
// живою підпискою, а не одноразовим читанням при монтуванні.
// choice — явний вибір; null — як у системі. setTheme повертає false, коли браузер не записав.
export function useTheme(): { theme: Theme; choice: Theme | null; toggleTheme: () => void; setTheme: (next: Theme | null) => boolean } {
  const [override, setOverride] = useState<Theme | null>(() => readStoredTheme());
  const [systemDark, setSystemDark] = useState<boolean>(() => systemPrefersDark());

  useEffect(() => {
    if (!window.matchMedia) {
      return;
    }
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = (e: MediaQueryListEvent): void => setSystemDark(e.matches);
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, []);

  // Вибір в іншій вкладці діє й тут.
  useEffect(() => {
    const sync = (e: StorageEvent): void => {
      if (e.key === STORAGE_KEY || e.key === null) setOverride(readStoredTheme());
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);

  const theme: Theme = override ?? (systemDark ? 'dark' : 'light');

  useLayoutEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  const toggleTheme = useCallback(() => {
    setOverride((current) => {
      const effective = current ?? (systemDark ? 'dark' : 'light');
      const next: Theme = effective === 'dark' ? 'light' : 'dark';
      try {
        localStorage.setItem(STORAGE_KEY, next);
      } catch {
        // Приватний режим / вичерпана квота — тема все одно застосується для поточної сесії.
      }
      return next;
    });
  }, [systemDark]);

  const setTheme = useCallback((next: Theme | null): boolean => {
    setOverride(next);
    try {
      if (next) localStorage.setItem(STORAGE_KEY, next);
      else localStorage.removeItem(STORAGE_KEY);
      return true;
    } catch {
      return false;
    }
  }, []);

  return { theme, choice: override, toggleTheme, setTheme };
}
