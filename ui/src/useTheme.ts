import { useEffect, useLayoutEffect, useState } from 'react';
import { toFontSize, type FontSize } from './fontSize';
import { toPalette, type Palette } from './palettes';
import type { UserSettings } from './useUserSettings';

export type Theme = 'light' | 'dark';

function systemPrefersDark(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export interface Look {
  // Що діє зараз.
  theme: Theme;
  // Явний вибір; null — як у системі.
  choice: Theme | null;
  palette: Palette;
  fontSize: FontSize;
}

// Світлість, кольори й шрифт із налаштувань — на сторінку. Доки людина не вибрала
// світлість сама, стежимо за системою живою підпискою.
export function useLook(settings: UserSettings): Look {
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

  const choice = settings.theme === 'light' || settings.theme === 'dark' ? settings.theme : null;
  const theme: Theme = choice ?? (systemDark ? 'dark' : 'light');
  const palette = toPalette(settings.palette);
  const fontSize = toFontSize(settings.fontSize);

  useLayoutEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    document.documentElement.setAttribute('data-palette', palette);
    document.documentElement.setAttribute('data-font', fontSize);
  }, [theme, palette, fontSize]);

  return { theme, choice, palette, fontSize };
}
