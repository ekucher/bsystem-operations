import { useCallback, useEffect, useLayoutEffect, useState } from 'react';

import { DEFAULT_PALETTE, toPalette, type Palette } from './palettes';

export type Theme = 'light' | 'dark';

const STORAGE_KEY = 'bsystem-ops-theme';
const PALETTE_KEY = 'bsystem-ops-palette';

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

function readStoredPalette(): Palette {
  try {
    return toPalette(localStorage.getItem(PALETTE_KEY));
  } catch {
    return DEFAULT_PALETTE;
  }
}

// Явний вибір оператора (localStorage) переважає системну тему; якщо
// оператор ще не перемикав тему вручну, стежимо за prefers-color-scheme
// живою підпискою, а не одноразовим читанням при монтуванні.
// choice — явний вибір; null — як у системі. setTheme повертає false, коли браузер не записав.
export function useTheme(): { theme: Theme; choice: Theme | null; toggleTheme: () => void; setTheme: (next: Theme | null) => boolean; palette: Palette; setPalette: (next: Palette) => boolean } {
  const [override, setOverride] = useState<Theme | null>(() => readStoredTheme());
  const [palette, setPaletteState] = useState<Palette>(() => readStoredPalette());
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
      if (e.key === PALETTE_KEY || e.key === null) setPaletteState(readStoredPalette());
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);

  const theme: Theme = override ?? (systemDark ? 'dark' : 'light');

  useLayoutEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    document.documentElement.setAttribute('data-palette', palette);
  }, [theme, palette]);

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

  const setPalette = useCallback((next: Palette): boolean => {
    setPaletteState(next);
    try {
      if (next === DEFAULT_PALETTE) localStorage.removeItem(PALETTE_KEY);
      else localStorage.setItem(PALETTE_KEY, next);
      return true;
    } catch {
      return false;
    }
  }, []);

  return { theme, choice: override, toggleTheme, setTheme, palette, setPalette };
}
