import { useEffect, useRef, useState } from 'react';
import type { EventPage, MonitorEvent } from './types';
import { useLoad } from './useLoad';

interface Paged { events: MonitorEvent[]; next: string | null }

// Разом, без повторів, від новіших.
function merge(a: MonitorEvent[], b: MonitorEvent[]): MonitorEvent[] {
  const byId = new Map([...a, ...b].map((e) => [e.id, e]));
  return [...byId.values()].sort((x, y) => Date.parse(y.at) - Date.parse(x.at) || Number(y.id) - Number(x.id));
}

// Стрічка подій сторінками. Перша оновлюється з опитуванням, наступні догружаються на вимогу.
export function usePages(load: (before: string | null) => Promise<EventPage>, key: string) {
  const first = useLoad(() => load(null), key);
  // Накопичене після першого «Показати ще»: опитування не викидає подій на межі сторінок.
  const [paged, setPaged] = useState<Paged | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [shownKey, setShownKey] = useState(key);
  // Номер відбору: відповідь, замовлена для попереднього, не застосовується.
  const generation = useRef(0);
  // Інший відбір — інші сторінки.
  if (shownKey !== key) {
    generation.current += 1;
    setShownKey(key);
    setPaged(null);
    setBusy(false);
    setFailed(false);
  }

  useEffect(() => {
    const page = first.data;
    if (!page) return;
    setPaged((old) => {
      if (!old) return old;
      const known = new Set(old.events.map((e) => e.id));
      // Нових більше, ніж сторінка: між ними й накопиченим дірка, тож починаємо від нової.
      if (page.next && page.events.length > 0 && !page.events.some((e) => known.has(e.id))) return null;
      return { events: merge(old.events, page.events), next: old.next };
    });
  }, [first.data]);

  const next = paged ? paged.next : first.data?.next ?? null;
  const events = !first.data ? null : paged ? merge(paged.events, first.data.events) : first.data.events;
  const loadMore = () => {
    if (!next || !events) return;
    const mine = generation.current;
    const shown = events;
    setBusy(true);
    setFailed(false);
    load(next).then(
      (page) => {
        if (mine !== generation.current) return;
        setPaged((old) => ({ events: merge(old?.events ?? shown, page.events), next: page.next }));
        setBusy(false);
      },
      () => {
        if (mine !== generation.current) return;
        setFailed(true);
        setBusy(false);
      },
    );
  };
  return { first, events, hasMore: !!next, loadMore, busy, failed };
}
