import { useRef, useState } from 'react';
import { listAlertChannels, listAlertGroups } from './api';
import { useLoad } from './useLoad';

// Відповідь на власну дію свіжіша за попереднє опитування.
function useFresh<T>(loader: () => Promise<T>, key: string) {
  const load = useLoad(loader, key);
  const [own, setOwn] = useState<{ base: T | null; data: T } | null>(null);
  const latest = useRef(load.data);
  latest.current = load.data;
  return {
    load,
    data: own && own.base === load.data ? own.data : load.data,
    set: (data: T) => setOwn({ base: latest.current, data }),
  };
}

// Загальні канали й групи разом: лише для адміністратора.
export function useAlerting() {
  const channels = useFresh(async () => (await listAlertChannels()).channels, 'channels');
  const groups = useFresh(listAlertGroups, 'groups');
  const known = !!channels.data && !!groups.data;
  const sends = !!channels.data?.some((c) => c.configured && c.enabled) || !!groups.data?.groups.some((g) => g.enabled && g.configured);
  return { channels, groups, silent: known && !sends, sends: known && sends };
}

export type Alerting = ReturnType<typeof useAlerting>;
export const SILENT_TEXT = 'Сповіщення нікуди не надсилаються: увімкніть канал або групу.';
