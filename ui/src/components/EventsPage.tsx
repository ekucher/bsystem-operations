import { useEffect, useState } from 'react';
import { getFleetEvents } from '../api';
import { nameOf } from '../fleet';
import { periodLabel, periodQuery } from '../period';
import { useStore } from '../store';
import { matchesTags, NO_TAGS } from '../tags';
import { ROWS_QUERY } from '../useFleet';
import { usePages } from '../usePages';
import EventList from './EventList';
import LoadState from './Load';
import PeriodPicker from './PeriodPicker';
import { TagFilterMenu, TagSelection } from './Tags';

const NONE = { text: '', result: 'bad', kind: 'all' };

export default function EventsPage() {
  const { overview, nights, tagFilter, setTagFilter, period, setPeriod } = useStore();
  const [f, setF] = useState(NONE);
  const [text, setText] = useState('');
  // Пошук іде на сервер, тож не на кожну літеру.
  useEffect(() => {
    const timer = window.setTimeout(() => setText(f.text.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [f.text]);
  const latest = nights[ROWS_QUERY]?.latest;
  const query = [
    periodQuery(period) || 'days=1',
    `result=${f.result}`,
    f.kind !== 'all' && `kind=${f.kind}`,
    text && `q=${encodeURIComponent(text)}`,
    tagFilter.ids.length > 0 && `tags=${tagFilter.ids.map(encodeURIComponent).join(',')}`,
    tagFilter.ids.length > 1 && `mode=${tagFilter.mode}`,
    tagFilter.none && 'untagged=1',
  ].filter(Boolean).join('&');
  const pages = usePages((before) => getFleetEvents(before ? `${query}&before=${encodeURIComponent(before)}` : query), query);
  const names = new Map((overview?.servers ?? []).map((s) => [s.id, { name: nameOf(s), hostname: s.hostname }]));
  const outside = (overview?.servers ?? []).filter((s) => !matchesTags(s, tagFilter) && s.group === 'action').length;
  const from = period.kind === 'range' ? period.from : latest;
  const to = period.kind === 'range' && latest && period.to < latest ? period.to : latest;
  const detailsFrom = nights[periodQuery(period)]?.detailsFrom ?? nights[ROWS_QUERY]?.detailsFrom;
  const noDetails = !!detailsFrom && !!to && to < detailsFrom;
  const label = latest ? (period.kind === 'days' ? `${period.n} ночей` : periodLabel(period, from!, to!)) : '';
  const set = (patch: Partial<typeof NONE>) => setF({ ...f, ...patch });
  const select = (title: string, key: 'result' | 'kind', options: [string, string][]) => (
    <label className="select">
      <span>{title}</span>
      <select value={f[key]} onChange={(e) => set({ [key]: e.target.value })}>
        {options.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
      </select>
    </label>
  );
  return (
    <section>
      <h1>Події</h1>
      {latest && <PeriodPicker period={period} latest={latest} from={from!} to={to!} onChange={setPeriod} />}
      <div className="filters">
        <label className="select grow">
          <span>Заклад, код або сервер</span>
          <input type="search" value={f.text} onChange={(e) => set({ text: e.target.value })} />
        </label>
        {select('Результат', 'result', [['bad', 'з проблемами'], ['all', 'усі']])}
        {select('Вид', 'kind', [['all', 'усі'], ['backup', 'копія'], ['baza', 'синхронізація BAZA'], ['maintenance', 'обслуговування'], ['health', 'перевірка стану'], ['other', 'інше']])}
        <TagFilterMenu />
      </div>
      <TagSelection outside={outside} />
      <p className="muted" role="status">
        {label}{pages.events && `. Показано подій: ${pages.events.length}${pages.hasMore ? ', є ще' : ''}`}
        {noDetails && ' · немає подробиць: події за ці ночі вже не зберігаються'}
      </p>
      <LoadState load={pages.first} />
      {pages.events && (pages.events.length === 0 ? (
        <div className="empty">
          <p>За цими умовами подій немає.</p>
          <button type="button" className="btn" onClick={() => { setF(NONE); setTagFilter(NO_TAGS); }}>Скинути умови</button>
        </div>
      ) : <div className="panel flush"><EventList events={pages.events} names={names} apart={f.result === 'bad'} /></div>)}
      {pages.failed && <p className="error" role="alert">Не вдалося отримати наступні події.</p>}
      {pages.hasMore && <button type="button" className="btn more" disabled={pages.busy} onClick={pages.loadMore}>Показати ще</button>}
    </section>
  );
}
