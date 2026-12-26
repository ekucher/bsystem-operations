// Власні налаштування користувача: зберігаються на сервері в його обліковому
// записі, тож діють на будь-якому комп'ютері й не змішуються з чужими.
import { useEffect, useRef, useState } from 'react';
import { ApiError, saveSettings } from './api';
import type { AuthUser } from './types';

// Лише змінені поля; що означає кожне, знають view.ts і useTheme.ts.
export type UserSettings = Record<string, unknown>;
// null прибирає поле. Відповідь — що сказати людині, або null, коли збережено.
export type SaveSettings = (patch: UserSettings) => Promise<string | null>;

// Останній вигляд у цьому браузері: з ним відкривається вхід, а інші вкладки
// того самого користувача підхоплюють зміну.
export const LAST_KEY = 'bsystem-ops-last';

function last(): { username: string; settings: UserSettings } {
  try {
    const value = JSON.parse(localStorage.getItem(LAST_KEY) ?? 'null') as { username?: unknown; settings?: unknown } | null;
    if (typeof value?.username === 'string' && value.settings && typeof value.settings === 'object' && !Array.isArray(value.settings)) {
      return { username: value.username, settings: value.settings as UserSettings };
    }
  } catch {
    // Не JSON або сховище недоступне.
  }
  return { username: '', settings: {} };
}

function remember(username: string, settings: UserSettings): void {
  try {
    localStorage.setItem(LAST_KEY, JSON.stringify({ username, settings }));
  } catch {
    // Без цього лише вхід буде типового вигляду.
  }
}

const merge = (settings: UserSettings, patch: UserSettings): UserSettings =>
  Object.fromEntries(Object.entries({ ...settings, ...patch }).filter(([, value]) => value !== null));

export function useUserSettings(): { settings: UserSettings; adopt: (user: AuthUser | null) => void; save: SaveSettings } {
  const [settings, setSettings] = useState<UserSettings>(() => last().settings);
  const current = useRef({ username: '', settings });
  // Чого сервер ще не зберіг: піде разом із наступною зміною.
  const unsaved = useRef<UserSettings>({});
  // Те саме після втрати сеансу: чекає, доки ця людина ввійде знову.
  const left = useRef<{ username: string; patch: UserSettings }>({ username: '', patch: {} });
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  // Номер входу: відмова запиту з минулого сеансу новіших налаштувань не чіпає.
  const visit = useRef(0);

  const show = (username: string, next: UserSettings) => {
    current.current = { username, settings: next };
    setSettings(next);
  };

  const save: SaveSettings = (patch) => {
    const { username } = current.current;
    const started = visit.current;
    const next = merge(current.current.settings, patch);
    show(username, next);
    // На вході облікового запису ще немає: діє лише тут.
    if (!username) return Promise.resolve(null);
    remember(username, next);
    unsaved.current = { ...unsaved.current, ...patch };
    // По черзі: пізніша зміна не має прийти на сервер раніше.
    const result = queue.current.then(async () => {
      if (current.current.username !== username || visit.current !== started) return null;
      const sent = unsaved.current;
      if (Object.keys(sent).length === 0) return null;
      unsaved.current = {};
      try {
        await saveSettings(username, sent);
        return null;
      } catch (err) {
        if (err instanceof ApiError && err.status === 409) return 'У цьому браузері ввійшов інший користувач. Оновіть сторінку.';
        if (visit.current !== started) return null;
        if (current.current.username === username) unsaved.current = { ...sent, ...unsaved.current };
        else if (left.current.username === username) left.current.patch = { ...sent, ...left.current.patch };
        return 'Монітор не зберіг налаштування. Вони діють, доки сторінку відкрито.';
      }
    });
    queue.current = result;
    return result;
  };

  const adopt = (user: AuthUser | null) => {
    if (!user) {
      if (current.current.username) left.current = { username: current.current.username, patch: unsaved.current };
      show('', current.current.settings);
      return;
    }
    // Запит попереднього користувача, що завис, нових не затримує.
    queue.current = Promise.resolve();
    visit.current += 1;
    unsaved.current = {};
    show(user.username, user.settings ?? {});
    remember(user.username, user.settings ?? {});
    const { username, patch } = left.current;
    left.current = { username: '', patch: {} };
    if (username === user.username && Object.keys(patch).length > 0) void save(patch);
  };

  useEffect(() => {
    const sync = (e: StorageEvent) => {
      if (e.key !== LAST_KEY) return;
      const other = last();
      if (other.username && other.username === current.current.username) show(other.username, other.settings);
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);

  return { settings, adopt, save };
}
