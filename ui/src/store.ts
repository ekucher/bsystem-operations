import { createContext, useContext } from 'react';
import type { Period } from './period';
import type { TagFilter } from './tags';
import type { FleetNights, MonitorServer, Overview } from './types';
import type { View } from './view';

export interface Store {
  overview: Overview | null;
  // Відповіді /admin/fleet/nights за параметрами запиту; failed — не вдалося отримати.
  nights: Record<string, FleetNights>;
  failed: Set<string>;
  updatedAt: number | null;
  offline: boolean;
  admin: boolean;
  tagFilter: TagFilter;
  setTagFilter: (f: TagFilter) => void;
  refresh: () => Promise<void>;
  period: Period;
  setPeriod: (p: Period) => void;
  openTake: (...servers: MonitorServer[]) => void;
  notify: (text: string) => void;
  view: View;
  // false — браузер не зберіг: вигляд діє лише до закриття вкладки.
  setView: (patch: Partial<View>) => boolean;
  resetView: () => boolean;
}
export const StoreContext = createContext<Store | null>(null);
export function useStore(): Store {
  const store = useContext(StoreContext);
  if (!store) throw new Error('StoreContext відсутній');
  return store;
}
