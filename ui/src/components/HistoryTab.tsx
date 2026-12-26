import { useState, type FormEvent } from 'react';
import { addNote, getHistory, getServerEvents } from '../api';
import { dayMonth, lowerFirst, plural, stamp } from '../fmt';
import { IconArchive, IconClock, IconList, IconPulse, IconWarning, IconWrench } from '../icons';
import { useStore } from '../store';
import type { MonitorServer } from '../types';
import { useLoad } from '../useLoad';
import { usePages } from '../usePages';
import EventList from './EventList';
import LoadState from './Load';

// «Що вже робили»: проблеми, дії й нотатки однією стрічкою.
function Cases({ server }: { server: MonitorServer }) {
  const { admin, offline, notify } = useStore();
  const load = useLoad(() => getHistory(server.id), server.id);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [limit, setLimit] = useState(8);
  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    try {
      await addNote(server.id, text.trim());
      load.reload();
      setText('');
      setError('');
      notify('Запис додано');
    } catch {
      setError('Не вдалося зберегти: монітор не відповідає.');
    }
  };
  const entries = load.data?.entries;
  const past = load.data?.pastCase;
  return (
    <section className="panel cases">
      <h2><IconClock /> Що вже робили</h2>
      <LoadState load={load} />
      {past && (
        <p className="past-case"><strong>Таке вже було:</strong> {dayMonth(`${past.from}T12:00:00Z`)}–{dayMonth(`${past.to}T12:00:00Z`)}, {plural(past.nights, 'ніч', 'ночі', 'ночей')}{past.reason && `: ${lowerFirst(past.reason)}`}{past.note && `. Записали: ${past.note}`}</p>
      )}
      {entries && (entries.length === 0 ? <p className="muted">Записів ще немає.</p> : (
        <ul className="actions-log">
          {entries.slice(0, limit).map((a, i) => (
            <li key={`${a.at}-${i}`}><span className="muted num">{stamp(a.at)}</span><span>{a.by ? `${a.by}: ` : ''}{a.text}</span></li>
          ))}
        </ul>
      ))}
      {entries && entries.length > limit && <button type="button" className="btn" onClick={() => setLimit(limit + 20)}>Показати ще</button>}
      {admin && server.status === 'approved' && (
        <form onSubmit={(e) => void add(e)}>
          <label className="field">Що допомогло? (необов’язково)<input maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} /></label>
          {error && <p className="error" role="alert">{error}</p>}
          <button type="submit" className="btn" disabled={offline || !text.trim()}>Додати запис</button>
        </form>
      )}
    </section>
  );
}

const FILTERS = [
  ['all', 'Усі', '', null],
  ['bad', 'З проблемами', '&result=bad', IconWarning],
  ['backup', 'Копії', '&kind=backup', IconArchive],
  ['maintenance', 'Обслуговування', '&kind=maintenance', IconWrench],
  ['health', 'Перевірка стану', '&kind=health', IconPulse],
] as const;

function Events({ server }: { server: MonitorServer }) {
  const [filter, setFilter] = useState<string>('all');
  const query = `limit=20${FILTERS.find((f) => f[0] === filter)![2]}`;
  const pages = usePages((before) => getServerEvents(server.id, before ? `${query}&before=${encodeURIComponent(before)}` : query), `${server.id}:${query}`);
  return (
    <section className="panel history">
      <h2><IconList /> Історія</h2>
      <div className="tabs" role="group" aria-label="Фільтр історії">
        {FILTERS.map(([key, label, , Icon]) => (
          <button key={key} type="button" className="tab" aria-pressed={filter === key} onClick={() => setFilter(key)}>{Icon && <Icon />}{label}</button>
        ))}
      </div>
      <LoadState load={pages.first} />
      {pages.events && (pages.events.length === 0 ? <p className="muted">Таких подій немає.</p> : <EventList events={pages.events} apart={filter === 'bad'} />)}
      {pages.failed && <p className="error" role="alert">Не вдалося отримати наступні події.</p>}
      {pages.hasMore && <button type="button" className="btn" disabled={pages.busy} onClick={pages.loadMore}>Показати ще</button>}
    </section>
  );
}

export default function HistoryTab({ server }: { server: MonitorServer }) {
  return (
    <>
      <Cases server={server} />
      <Events server={server} />
    </>
  );
}
