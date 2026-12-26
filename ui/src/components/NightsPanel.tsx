import { useState, type KeyboardEvent } from 'react';
import { getServerEvents } from '../api';
import { nightLabel, nightShort } from '../fmt';
import { IconCalendar } from '../icons';
import type { NightCell, RunOutcome } from '../types';
import { useLoad } from '../useLoad';
import LoadState from './Load';
import NightBar, { NIGHT_TEXT } from './NightBar';
import { Legend, summaryOfNights } from './NightMatrix';
import StageList, { duration, usePhone } from './StageList';

const OUTCOME: Record<RunOutcome, string> = { ok: 'готово', warning: 'з попередженням', error: 'з помилкою' };
const outcome = (value: RunOutcome | null): string => (value ? OUTCOME[value] : '—');
const toMinutes = (ms: number): number => Math.round(ms / 60_000);

const sentence = (n: NightCell): string => [
  NIGHT_TEXT[n.state],
  n.enabled ? `${n.published ?? '?'} з ${n.enabled} компонентів` : null,
  n.durationMs ? `тривалість ${duration(n.durationMs)}` : null,
  n.attempts > 1 ? `прогонів: ${n.attempts}` : null,
  n.maintenance ? `обслуговування ${OUTCOME[n.maintenance]}` : null,
].filter(Boolean).join(', ');

// Найбільша ширина однієї ночі: кілька ночей не розтягуємо на всю сторінку.
const NIGHT_PX = 42;

// Етапи копії тягнуться з подій ночі лише на вимогу.
function NightStages({ serverId, night }: { serverId: string; night: string }) {
  const load = useLoad(() => getServerEvents(serverId, `kind=backup&from=${night}&to=${night}&limit=10`), `${serverId}:${night}`);
  const runs = load.data?.events.filter((e) => e.stages?.length) ?? [];
  return (
    <>
      <LoadState load={load} />
      {load.data && runs.length === 0 && <p className="muted">Подробиць етапів за цю ніч немає.</p>}
      {runs.map((e) => <StageList key={e.id} stages={e.stages!} />)}
    </>
  );
}

export default function NightsPanel({ serverId, nights: all }: { serverId: string; nights: NightCell[] }) {
  const phone = usePhone();
  const nights = phone ? all.slice(-14) : all;
  const [date, setDate] = useState<string | null>(null);
  const [table, setTable] = useState(false);
  const [show, setShow] = useState<'result' | 'backup' | 'maintenance'>('result');
  const [stages, setStages] = useState(false);
  if (!nights.length) return <section className="panel"><h2><IconCalendar /> Ночі</h2><p className="muted">Даних про ночі ще немає.</p></section>;
  // Графік обслуговування — лише коли API дає тривалість по ночах.
  const upkeep = all.some((n) => n.maintenanceDurationMs != null);
  const minutes = (n: NightCell): number | null => {
    const ms = show === 'maintenance' ? n.maintenanceDurationMs : n.durationMs;
    return ms == null ? null : toMinutes(ms);
  };
  const known = nights.flatMap((n) => minutes(n) ?? []);
  const longest = Math.max(1, ...known);
  const bar = (n: NightCell): number => ((minutes(n) ?? 0) / longest) * 58;
  const found = date ? nights.findIndex((n) => n.night === date) : -1;
  const lastKnown = nights.reduce((last, n, i) => (n.state === 'pending' ? last : i), nights.length - 1);
  const index = found < 0 ? lastKnown : found;
  const night = nights[index];
  const step = 16;
  const onKey = (e: KeyboardEvent) => {
    const next = e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? index - 1 : e.key === 'ArrowRight' || e.key === 'ArrowUp' ? index + 1 : e.key === 'Home' ? 0 : e.key === 'End' ? nights.length - 1 : null;
    if (next === null) return;
    e.preventDefault();
    setDate(nights[Math.max(0, Math.min(nights.length - 1, next))].night);
  };
  const title = nights.map((n) => ({ night: n.night, state: n.state }));
  return (
    <section className="panel nights" aria-labelledby="nights-title">
      <div className="panel-head">
        <h2 id="nights-title"><IconCalendar /> Ночей: {nights.length}</h2>
        <div className="night-show" role="group" aria-label="Що показувати на графіку">
          {([['result', 'Результат'], ['backup', 'Тривалість копії'], ...(upkeep ? [['maintenance', 'Тривалість обслуговування'] as const] : [])] as const).map(([key, label]) => (
            <button key={key} type="button" className="tab" aria-pressed={show === key} onClick={() => setShow(key)}>{label}</button>
          ))}
          {show !== 'result' && <span className="muted">{known.length ? `висота — хвилини, найбільше ${longest} хв` : 'немає даних про тривалість'}</span>}
        </div>
        <button type="button" className="btn" aria-expanded={table} onClick={() => setTable(!table)}>{table ? 'Сховати таблицю' : 'Показати таблицею'}</button>
      </div>
      <div className="nightpick" style={{ maxWidth: nights.length * NIGHT_PX }} title="Стрілки міняють ніч, Home і End — крайні" role="slider" tabIndex={0} aria-label={`Вибір ночі. ${summaryOfNights(title)}`} aria-valuemin={1} aria-valuemax={nights.length} aria-valuenow={index + 1} aria-valuetext={`${nightLabel(night.night)}: ${sentence(night)}`} onKeyDown={onKey}>
        <svg viewBox={`0 0 ${nights.length * step} 76`} preserveAspectRatio="none" aria-hidden="true">
          {nights.map((n, i) => (
            <g key={n.night} onClick={() => setDate(n.night)}>
              <rect className={i === index ? 'hit selected' : 'hit'} x={i * step} y={0} width={step} height={76} />
              {show === 'result'
                ? <g transform="translate(0 6)"><NightBar state={n.state} x={i * step + 2} width={step - 4} height={58} /></g>
                : <rect className="dur" x={i * step + 2} y={64 - bar(n)} width={step - 4} height={bar(n)}><title>{`${nightLabel(n.night)}: ${minutes(n) === null ? 'немає даних' : `${minutes(n)} хв`}`}</title></rect>}
              {i === index && <rect className="marker" x={i * step + 2} y={70} width={step - 4} height={4} />}
            </g>
          ))}
        </svg>
        <div className="axis" aria-hidden="true">
          {(nights.length < 5 ? [0, nights.length - 1] : [0, Math.floor((nights.length - 1) / 2), nights.length - 1])
            .filter((n, i, list) => list.indexOf(n) === i).map((n) => <span key={n}>{nightShort(nights[n].night)}</span>)}
        </div>
      </div>
      <div className="night-detail" aria-live="polite">
        <p><strong>{nightLabel(night.night)}</strong> · {sentence(night)}</p>
        {night.reason && <p className="night-reason">{night.reason}</p>}
      </div>
      <details className="night-stages" open={stages} onToggle={(e) => setStages(e.currentTarget.open)}>
        <summary>Етапи цієї ночі</summary>
        {stages && <NightStages serverId={serverId} night={night.night} />}
      </details>
      {table && (
        <div className="table-scroll" tabIndex={0} role="region" aria-label="Таблиця ночей">
          <table className="night-table">
            <thead><tr><th>Ніч</th><th>Результат</th><th>Копія, хв</th><th>Обслуговування</th>{upkeep && <th>Обсл., хв</th>}<th>Причина</th></tr></thead>
            <tbody>
              {[...all].reverse().map((n) => (
                <tr key={n.night}><td className="num">{nightLabel(n.night)}</td><td>{NIGHT_TEXT[n.state]}</td><td className="num">{n.durationMs === null ? '—' : toMinutes(n.durationMs)}</td><td>{outcome(n.maintenance)}</td>{upkeep && <td className="num">{n.maintenanceDurationMs == null ? '—' : toMinutes(n.maintenanceDurationMs)}</td>}<td>{n.reason ?? ''}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Legend />
    </section>
  );
}
