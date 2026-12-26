import { useRef, useState } from 'react';
import { listAlertChannels, listAlertGroups } from './api';
import { useLoad } from './useLoad';

// Відповідь на власну дію свіжіша за будь-яке опитування, надіслане до неї,
// хоч би коли та відповідь прийшла.
function useFresh<T>(loader: () => Promise<T>, key: string) {
  const changes = useRef(0);
  const load = useLoad(async () => {
    const sent = changes.current;
    return { sent, value: await loader() };
  }, key);
  const [own, setOwn] = useState<{ change: number; data: T } | null>(null);
  return {
    load,
    data: own && (!load.data || load.data.sent < own.change) ? own.data : (load.data?.value ?? null),
    set: (data: T) => setOwn({ change: ++changes.current, data }),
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
