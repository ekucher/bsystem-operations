// Налаштування вигляду: єдине місце типових значень. Зберігаються в браузері
// окремо для кожного входу, і лише змінені поля.
import type { ServerStatusRow, StatusState } from './types';

export interface View {
  startPage: 'overview' | 'status';
  // true — ділити «Потрібна дія» за видом проблеми.
  overviewGroups: boolean;
  // auto — згортати «Гаразд», коли серверів понад 12.
  overviewOk: 'auto' | 'collapsed' | 'open';
  // true — статистику відкрито одразу.
  overviewStats: boolean;
  overviewSort: 'urgency' | 'name' | 'code';
  statusSort: 'state' | 'name';
  // Ключі прихованих стовпців.
  statusHidden: string[];
  // Порожньо — порядок API; нові стовпці стають у кінці.
  statusOrder: string[];
}

export const DEFAULTS: View = {
  startPage: 'overview', overviewGroups: true, overviewOk: 'auto', overviewStats: false,
  overviewSort: 'urgency', statusSort: 'state', statusHidden: [], statusOrder: [],
};

export const viewKey = (username: string): string => `bsystem-ops-view:${username}`;

// Те, чого браузер не записав: діє, доки вкладку не закрито.
const unsaved = new Map<string, object>();

function stored(username: string): Record<string, unknown> {
  let value: unknown = null;
  try {
    value = JSON.parse(localStorage.getItem(viewKey(username)) ?? 'null');
  } catch {
    // Не JSON або сховище недоступне — типові.
  }
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

const oneOf = <T,>(value: unknown, allowed: readonly T[], fallback: T): T => (allowed.includes(value as T) ? (value as T) : fallback);
const keys = (value: unknown): string[] => (Array.isArray(value) ? [...new Set(value.filter((v): v is string => typeof v === 'string'))].slice(0, 50) : []);

export function readView(username: string): View {
  const raw: Record<string, unknown> = { ...stored(username), ...unsaved.get(username) };
  return {
    startPage: oneOf(raw.startPage, ['overview', 'status'], DEFAULTS.startPage),
    overviewGroups: oneOf(raw.overviewGroups, [true, false], DEFAULTS.overviewGroups),
    overviewOk: oneOf(raw.overviewOk, ['auto', 'collapsed', 'open'], DEFAULTS.overviewOk),
    overviewStats: oneOf(raw.overviewStats, [true, false], DEFAULTS.overviewStats),
    overviewSort: oneOf(raw.overviewSort, ['urgency', 'name', 'code'], DEFAULTS.overviewSort),
    statusSort: oneOf(raw.statusSort, ['state', 'name'], DEFAULTS.statusSort),
    statusHidden: keys(raw.statusHidden),
    statusOrder: keys(raw.statusOrder),
  };
}

// Зміна накладається на щойно прочитаний об'єкт: невідомі поля й зміни іншої
// вкладки лишаються. false — браузер не записав.
export function saveView(username: string, patch: Partial<View>): boolean {
  try {
    localStorage.setItem(viewKey(username), JSON.stringify({ ...stored(username), ...unsaved.get(username), ...patch }));
    unsaved.delete(username);
    return true;
  } catch {
    unsaved.set(username, { ...unsaved.get(username), ...patch });
    return false;
  }
}

export function clearView(username: string): boolean {
  try {
    localStorage.removeItem(viewKey(username));
    unsaved.delete(username);
    return true;
  } catch {
    unsaved.set(username, DEFAULTS);
    return false;
  }
}

export function arrange<T extends { key: string }>(columns: T[], order: string[]): T[] {
  const rank = (key: string) => (order.includes(key) ? order.indexOf(key) : order.length);
  return [...columns].sort((a, b) => rank(a.key) - rank(b.key));
}

// Заради нього монітор і є: без нього сервер, що ще не має жодної копії,
// виглядав би справним.
export const ALWAYS_SHOWN = 'backup';

// Коли сховано всі наявні стовпці (решту прибрав API), не ховаємо жодного.
export function hiddenColumns(columns: { key: string }[], keys: string[]): Set<string> {
  const hidden = keys.filter((key) => key !== ALWAYS_SHOWN);
  return new Set(columns.every(({ key }) => hidden.includes(key)) ? [] : hidden);
}

export const inState = (rows: ServerStatusRow[], key: string, state: StatusState): number => rows.filter((row) => row.cells[key]?.state === state).length;
