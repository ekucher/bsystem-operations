import { useEffect, useState } from 'react';
import type { EventPage, MonitorEvent } from './types';
import { useLoad } from './useLoad';

// Стрічка подій сторінками. Перша оновлюється з опитуванням, наступні догружаються на вимогу.
export function usePages(load: (before: string | null) => Promise<EventPage>, key: string) {
  const first = useLoad(() => load(null), key);
  const [more, setMore] = useState<{ events: MonitorEvent[]; next: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [shownKey, setShownKey] = useState(key);
  // Інший відбір — інші сторінки.
  if (shownKey !== key) {
    setShownKey(key);
    setMore(null);
    setFailed(false);
  }
  useEffect(() => setBusy(false), [key]);

  const next = more ? more.next : first.data?.next ?? null;
  const seen = new Set(first.data?.events.map((e) => e.id));
  const events = first.data ? [...first.data.events, ...(more?.events.filter((e) => !seen.has(e.id)) ?? [])] : null;
  const loadMore = () => {
    if (!next) return;
    setBusy(true);
    setFailed(false);
    load(next).then(
      (page) => { setMore((old) => ({ events: [...(old?.events ?? []), ...page.events], next: page.next })); setBusy(false); },
      () => { setFailed(true); setBusy(false); },
    );
  };
  return { first, events, hasMore: !!next, loadMore, busy, failed };
}
