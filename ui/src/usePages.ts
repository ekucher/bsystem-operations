import { useLayoutEffect, useRef, useState } from 'react';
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
  const loading = useRef(false);
  // Номер відбору: відповідь, замовлена для попереднього, не застосовується.
  const generation = useRef(0);
  // Інший відбір — інші сторінки.
  if (shownKey !== key) {
    generation.current += 1;
    loading.current = false;
    setShownKey(key);
    setPaged(null);
    setBusy(false);
    setFailed(false);
  }

  // Перша сторінка з минулого опитування: за нею видно, чи немає між сторінками дірки.
  const last = useRef<{ key: string; events: MonitorEvent[] } | null>(null);
  const fetchPage = (before: string) => {
    const mine = generation.current;
    loading.current = true;
    setBusy(true);
    setFailed(false);
    const finish = (failure: boolean) => {
      loading.current = false;
      setBusy(false);
      setFailed(failure);
    };
    load(before).then(
      (page) => {
        if (mine !== generation.current) return;
        setPaged((old) => ({ events: merge(old?.events ?? [], page.events), next: page.next }));
        finish(false);
      },
      () => { if (mine === generation.current) finish(true); },
    );
  };

  // До показу: інакше на мить видно дірку, а натиск у цю мить загубився б.
  useLayoutEffect(() => {
    const page = first.data;
    if (!page) return;
    const known = last.current?.key === key ? last.current.events : null;
    last.current = { key, events: page.events };
    if (!known) return;
    // Нових більше, ніж сторінка: між ними й накопиченим дірка, тож починаємо від нової.
    const gap = known.length > 0 && !page.events.some((e) => known.some((k) => k.id === e.id));
    if (page.next && !gap) {
      setPaged((old) => old && { events: merge(old.events, page.events), next: old.next });
      return;
    }
    // Без next перша сторінка містить усе, накопичене вже зайве.
    generation.current += 1;
    setPaged(null);
    setBusy(false);
    setFailed(false);
    if (loading.current && page.next) {
      setPaged({ events: page.events, next: page.next });
      fetchPage(page.next);
    } else {
      loading.current = false;
    }
  }, [first.data]);

  const next = paged ? paged.next : first.data?.next ?? null;
  const events = !first.data ? null : paged ? merge(paged.events, first.data.events) : first.data.events;
  const loadMore = () => {
    if (!next || !events) return;
    // Показане стає накопиченим одразу: опитування під час завантаження дірки не лишить.
    setPaged({ events, next });
    fetchPage(next);
  };
  return { first, events, hasMore: !!next, loadMore, busy, failed };
}
