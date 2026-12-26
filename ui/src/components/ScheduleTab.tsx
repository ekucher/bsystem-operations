import { useState, type KeyboardEvent } from 'react';
import { getRuns } from '../api';
import { nightLabel, nightShort, stamp, time } from '../fmt';
import { IconCalendar, IconChevronLeft, IconChevronRight, IconWarning } from '../icons';
import { addDays } from '../period';
import { useStore } from '../store';
import type { Runs, TaskRun } from '../types';
import { ROWS_QUERY } from '../useFleet';
import { useLoad } from '../useLoad';
import LoadState from './Load';
import { duration } from './StageList';

// Лише фактичні запуски з подій: плану, «пропущено» й «із запізненням» монітор ще не знає.
const TASKS: [TaskRun['task'], string][] = [['ARCHIV', 'BRAVO_ARCHIV'], ['MAINTENANCE', 'BRAVO_MAINTENANCE'], ['HEALTH', 'BRAVO_HEALTH'], ['SyncBAZA', 'SyncBAZA']];
const RESULT: Record<TaskRun['result'], string> = { ok: 'успішно', warning: 'з попередженням', error: 'помилка', skipped: 'пропущено: уже працював інший екземпляр' };
const LOOK: Record<TaskRun['result'], string> = { ok: 'ontime', warning: 'late', error: 'error', skipped: 'missed' };
const MARK: Record<TaskRun['result'], string> = { ok: '', warning: '!', error: '✕', skipped: '' };

const startOf = (r: TaskRun): number => Date.parse(r.startedAt ?? r.finishedAt);
// Від старіших до новіших: порядок відповіді контракт не обіцяє.
const inOrder = (runs: TaskRun[]): TaskRun[] => [...runs].sort((a, b) => startOf(a) - startOf(b));
const describe = (r: TaskRun): string => `${TASKS.find((t) => t[0] === r.task)![1]}, ${stamp(startOf(r))}, ${RESULT[r.result]}${r.durationMs === null ? '' : `, ${duration(r.durationMs)}`}`;

function Timeline({ data, dates }: { data: Runs; dates: string[] }) {
  const [selected, setSelected] = useState(0);
  const from = Date.parse(data.from);
  const span = dates.length * 86_400_000;
  const rows = TASKS.filter(([id]) => data.runs.some((r) => r.task === id));
  const flat = rows.flatMap(([id]) => inOrder(data.runs).filter((r) => r.task === id));
  if (!flat.length) return <p className="muted">За цей час запусків у даних немає.</p>;
  const index = Math.min(selected, flat.length - 1);
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const next = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? index - 1 : e.key === 'ArrowRight' || e.key === 'ArrowDown' ? index + 1 : e.key === 'Home' ? 0 : e.key === 'End' ? flat.length - 1 : null;
    if (next === null) return;
    e.preventDefault();
    const n = Math.max(0, Math.min(flat.length - 1, next));
    setSelected(n);
    e.currentTarget.querySelector<HTMLElement>(`[data-run="${n}"]`)?.focus();
  };
  const ticks = dates.length === 1 ? [0, 6, 12, 18, 24].map((h) => [h / 24, time(from + h * 3_600_000)] as const) : dates.map((d, i) => [(i + 0.5) / dates.length, nightShort(d)] as const);
  return (
    <>
      <div className="timeline" role="group" aria-label="Шкала запусків: стрілки переходять між запусками" onKeyDown={onKey}>
        {rows.map(([id, title]) => (
          <div key={id} className="tl-row">
            <span className="tl-name">{title}</span>
            <div className="tl-track">
              {flat.map((r, i) => r.task === id && (
                <button key={r.eventId} type="button" data-run={i} tabIndex={i === index ? 0 : -1} className={`tl-run tl-${LOOK[r.result]}${i === index ? ' selected' : ''}`}
                  style={{ left: `${Math.min(99.5, Math.max(0, ((startOf(r) - from) / span) * 100))}%`, width: `${Math.max(0.4, ((r.durationMs ?? 0) / span) * 100)}%` }}
                  aria-label={describe(r)} title={describe(r)} onClick={() => setSelected(i)} onFocus={() => setSelected(i)}>
                  {MARK[r.result]}
                </button>
              ))}
            </div>
          </div>
        ))}
        <div className="tl-row" aria-hidden="true">
          <span />
          <div className="tl-axis">{ticks.map(([x, label], i) => <span key={i} style={{ left: `${x * 100}%` }}>{label}</span>)}</div>
        </div>
      </div>
      <p aria-live="polite" className="tl-detail">{describe(flat[index])}: {flat[index].text}</p>
      <p className="legend-line"><span><i className="tl-run tl-ontime" /> успішно</span><span><i className="tl-run tl-late">!</i> з попередженням</span><span><i className="tl-run tl-missed" /> пропущено через інший екземпляр</span><span><i className="tl-run tl-error">✕</i> помилка</span></p>
    </>
  );
}

// Копіювання й обслуговування, що йшли одночасно.
function overlaps(runs: TaskRun[]): [TaskRun, TaskRun][] {
  const heavy = runs.filter((r) => (r.task === 'ARCHIV' || r.task === 'MAINTENANCE') && r.startedAt).sort((a, b) => startOf(a) - startOf(b));
  return heavy.flatMap((a, i) => heavy.slice(i + 1).filter((b) => b.task !== a.task && startOf(b) < Date.parse(a.finishedAt)).map((b): [TaskRun, TaskRun] => [a, b]));
}

function Window({ serverId, latest }: { serverId: string; latest: string }) {
  const [mode, setMode] = useState<'day' | 'week'>('day');
  const [chosen, setEnd] = useState<string | null>(null);
  const [table, setTable] = useState(false);
  const end = chosen ?? latest;
  const days = mode === 'day' ? 1 : 7;
  const dates = Array.from({ length: days }, (_, i) => addDays(end, i - days + 1));
  const query = `from=${dates[0]}&to=${end}`;
  const load = useLoad(() => getRuns(serverId, query), `${serverId}:${query}`);
  const floor = addDays(latest, -29);
  const move = (n: number) => { const next = addDays(end, n * days); setEnd(next >= latest ? null : next < floor ? floor : next); };
  const cross = load.data ? overlaps(load.data.runs) : [];
  return (
    <section className="panel">
      <h2><IconCalendar /> Запуски: {mode === 'day' ? nightLabel(end).replace('ніч', 'доба') : `${nightShort(dates[0])}–${nightShort(end)}`}</h2>
      <div className="buttons tl-controls">
        <button type="button" className="tab" aria-pressed={mode === 'day'} onClick={() => setMode('day')}>Доба</button>
        <button type="button" className="tab" aria-pressed={mode === 'week'} onClick={() => setMode('week')}>Тиждень</button>
        <button type="button" className="btn" onClick={() => move(-1)} disabled={end <= floor} aria-label="Раніше"><IconChevronLeft /></button>
        <button type="button" className="btn" onClick={() => move(1)} disabled={end >= latest} aria-label="Пізніше"><IconChevronRight /></button>
        <button type="button" className="btn" aria-expanded={table} onClick={() => setTable(!table)}>{table ? 'Показати шкалою' : 'Показати таблицею'}</button>
      </div>
      <p className="muted">Доба починається опівдні, щоб нічні завдання не розривались.</p>
      <LoadState load={load} />
      {load.data && (table ? (
        <div className="table-scroll" tabIndex={0} role="region" aria-label="Таблиця запусків">
          <table className="night-table">
            <thead><tr><th>Завдання</th><th>Коли</th><th>Результат</th><th>Тривалість</th></tr></thead>
            <tbody>{inOrder(load.data.runs).reverse().map((r) => <tr key={r.eventId}><td>{r.task}</td><td className="num">{stamp(startOf(r))}</td><td>{RESULT[r.result]}</td><td className="num">{duration(r.durationMs) || '—'}</td></tr>)}</tbody>
          </table>
        </div>
      ) : <Timeline key={query} data={load.data} dates={dates} />)}
      {cross.length > 0 && <p className="overlap"><IconWarning />Накладання: {cross.slice(0, 2).map(([a, b]) => `${a.task} і ${b.task}, ${stamp(startOf(b))}`).join('; ')}</p>}
    </section>
  );
}

function Tasks({ serverId }: { serverId: string }) {
  const load = useLoad(() => getRuns(serverId, 'days=30'), serverId);
  const data = load.data;
  return (
    <section className="panel">
      <h2>Завдання</h2>
      <LoadState load={load} />
      {data && (
        <div className="table-scroll" tabIndex={0} role="region" aria-label="Таблиця завдань">
          <table className="night-table tasks">
            <thead><tr><th>Завдання</th><th>Останній запуск</th><th>Результат</th></tr></thead>
            <tbody>
              {TASKS.map(([id, title]) => {
                const last = inOrder(data.runs).reverse().find((r) => r.task === id);
                return <tr key={id}><td>{title}</td><td className="num">{last ? stamp(startOf(last)) : '—'}</td><td>{last ? RESULT[last.result] : 'немає даних'}</td></tr>;
              })}
              <tr><td>Сигнал «живий»</td><td className="num">{data.lastHeartbeatAt ? stamp(data.lastHeartbeatAt) : '—'}</td><td>{data.lastHeartbeatAt ? 'сигнал отримано' : 'немає даних'}</td></tr>
            </tbody>
          </table>
        </div>
      )}
      <p className="muted">Показано лише запуски, відомі з подій, за 30 діб.</p>
    </section>
  );
}

export default function ScheduleTab({ serverId }: { serverId: string }) {
  const latest = useStore().nights[ROWS_QUERY]?.latest;
  if (!latest) return <div className="skeleton" role="status" aria-label="Завантаження"><i /><i /></div>;
  return (
    <>
      <Window serverId={serverId} latest={latest} />
      <Tasks serverId={serverId} />
    </>
  );
}
