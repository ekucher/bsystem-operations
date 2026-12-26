import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, getFleetNights, getOverview } from './api';
import { chartQuery, periodQuery, type Period } from './period';
import type { FleetNights, Overview } from './types';

const POLL_MS = 30_000;
// Смуги ночей у рядках списку.
export const ROWS_QUERY = 'days=30';

// Опитування огляду. Невдале опитування нічого не стирає: лишаються останні дані.
export function useFleet(period: Period) {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [nights, setNights] = useState<Record<string, FleetNights>>({});
  const [failed, setFailed] = useState<Set<string>>(new Set());
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [offline, setOffline] = useState(false);
  const sequence = useRef(0);
  const busy = useRef(0);

  const refresh = useCallback(async () => {
    const mine = ++sequence.current;
    busy.current += 1;
    const got: Record<string, FleetNights> = {};
    const lost = new Set<string>();
    let unreachable = false;
    let next: Overview | null = null;
    const nightsFor = async (query: string) => {
      try {
        got[query] = await getFleetNights(query);
      } catch (error) {
        lost.add(query);
        // 400 — негодящий період в адресі, а не втрачений зв'язок.
        if (!(error instanceof ApiError && error.status === 400)) unreachable = true;
      }
    };
    await Promise.all([
      getOverview().then((value) => { next = value; }, () => { unreachable = true; }),
      nightsFor(ROWS_QUERY).then(() => {
        const latest = got[ROWS_QUERY]?.latest;
        const queries = new Set([periodQuery(period), latest ? chartQuery(period, latest) : ROWS_QUERY]);
        // Немає зв'язку: решта запитів лише чекала б той самий строк.
        if (!latest) queries.forEach((q) => lost.add(q));
        if (!latest) queries.clear();
        queries.delete(ROWS_QUERY);
        return Promise.all([...queries].map(nightsFor));
      }),
    ]);
    busy.current -= 1;
    // Відповідь старішого запиту не повинна перекрити новішу.
    if (mine !== sequence.current) return;
    setNights((old) => ({ ...old, ...got }));
    setFailed(lost);
    if (next) setOverview(next);
    setOffline(unreachable);
    if (!unreachable) setUpdatedAt(Date.now());
  }, [period]);

  useEffect(() => {
    void refresh();
    // Повільний запит не перебиваємо наступним, інакше відповідь так і не показалась би.
    const timer = window.setInterval(() => { if (!busy.current) void refresh(); }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [refresh]);

  return { overview, nights, failed, updatedAt, offline, refresh };
}
