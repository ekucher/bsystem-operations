import { Fragment, useState, type KeyboardEvent } from 'react';
import { nightLabel, nightShort } from '../fmt';
import { IconArchive, IconCalendar, IconCloudUp, IconPulse, IconWrench } from '../icons';
import { chartQuery, periodLabel, periodQuery } from '../period';
import { CLASS_TITLE, columnsFor, NIGHT_CLASSES, noneText, offText, RESULTS, resultText, stageCount, STAGES, type NightClass, type Pick } from '../progress';
import { useStore } from '../store';
import type { FleetNights, MonitorServer, StageResult } from '../types';
import { ROWS_QUERY } from '../useFleet';
import { useWidth } from '../useWidth';

const STAGE_ICON = { backup: IconArchive, offsite: IconCloudUp, maintenance: IconWrench, health: IconPulse };

// «Ця ніч»: чотири етапи. Без onPick (настінний екран) числа не натискаються.
export function TonightRows({ data, selected, onPick }: { data: FleetNights; selected: Set<string>; onPick?: (p: Pick) => void }) {
  const noDetails = data.to < data.detailsFrom;
  const tonight = data.from === data.latest;
  return (
    <ul className="tonight">
      {STAGES.map(([stage, title]) => {
        const { count, total } = stageCount(data, stage, selected);
        const parts: StageResult[] = RESULTS.filter((r) => (r === 'ok' && total > 0) || count[r] > 0);
        if (count.off) parts.push('off');
        const StageIcon = STAGE_ICON[stage];
        const words = (r: StageResult): string => (r === 'ok' ? `${count.ok} із ${total} готово`
          : r === 'none' && tonight ? noneText(data, stage, data.stages[stage].servers.none.filter((id) => selected.has(id)))
          : r === 'off' && tonight ? offText(data, data.stages[stage].servers.off.filter((id) => selected.has(id)))
          : `${count[r]} ${resultText(r, count[r])}`);
        return (
          <li key={stage} data-stage={stage}>
            <span className="tonight-name"><StageIcon />{title}</span>
            <span className="tonight-parts">
              {noDetails && (stage === 'maintenance' || stage === 'health') ? <span>немає подробиць за ці ночі</span> : parts.length === 0 ? <span>немає серверів</span> : parts.map((r, i) => {
                const text = words(r);
                return (
                  <Fragment key={r}>
                    {i > 0 && ' · '}
                    {onPick && count[r] > 0
                      ? <button type="button" data-result={r} onClick={() => onPick({ kind: 'tonight', stage, result: r })}>{text}</button>
                      : <span data-result={r}>{text}</span>}
                  </Fragment>
                );
              })}
            </span>
            <span className="bar" aria-hidden="true">
              {RESULTS.filter((r) => count[r] > 0).map((r) => (
                <span key={r} className={`seg seg-${r}`} style={{ flexGrow: count[r] }} title={words(r)}
                  onClick={onPick && (() => onPick({ kind: 'tonight', stage, result: r }))} />
              ))}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

const HEIGHT = 92;

// Стовпчик на ніч (понад 90 ночей API віддає тижні) для всіх серверів разом, знизу частка повних копій.
export function NightsChart({ data, selected: ids, onPick }: { data: FleetNights; selected: Set<string> | null; onPick: (p: Pick) => void }) {
  const { period, setPeriod } = useStore();
  const [ref, width] = useWidth<HTMLDivElement>();
  const [selected, setSelected] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [table, setTable] = useState(false);
  const columns = columnsFor(data, ids);
  if (!columns.length) return null;
  const weekly = data.granularity === 'week';
  const title = `${columns.length} ${weekly ? 'тижнів' : 'ночей'}`;
  // Короткий період виділено на тлі 30 ночей.
  const marked = columns.filter((c) => period.kind === 'night'
    ? c.from === data.latest
    : period.kind === 'range' && chartQuery(period, data.latest) !== periodQuery(period) && c.from >= period.from && c.from <= period.to).map((c) => c.from);
  type Column = (typeof columns)[number];
  const sentence = (n: Column) => `${weekly ? `тиждень з ${nightShort(n.from)}` : nightLabel(n.from)}: повних ${n.counts.full} із ${n.total}${NIGHT_CLASSES.slice(1).filter((c) => n.counts[c]).map((c) => `, ${CLASS_TITLE[c]} ${n.counts[c]}`).join('')}`;
  // Натиснута ніч (або тиждень) стає періодом огляду.
  const choose = (n: Column, cls?: NightClass | 'notfull') => {
    setPeriod({ kind: 'range', from: n.from, to: n.to });
    if (!weekly && cls) onPick({ kind: 'night', date: n.from, cls });
  };
  const whole = (n: Column) => choose(n, n.counts.full === n.total ? 'full' : 'notfull');
  const found = columns.findIndex((n) => n.from === (selected ?? marked[marked.length - 1]));
  const index = found < 0 ? columns.length - 1 : found;
  const night = columns.find((n) => n.from === hover) ?? columns[index];
  const step = width / columns.length;
  const w = Math.max(3, step - 3);
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      return whole(columns[index]);
    }
    const next = e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? index - 1 : e.key === 'ArrowRight' || e.key === 'ArrowUp' ? index + 1 : e.key === 'Home' ? 0 : e.key === 'End' ? columns.length - 1 : null;
    if (next === null) return;
    e.preventDefault();
    setHover(null);
    setSelected(columns[Math.max(0, Math.min(columns.length - 1, next))].from);
  };
  const total = Math.max(1, ...columns.map((n) => n.total));
  return (
    <div className="chart">
      <div className="chart-head">
        <h3><IconCalendar /> {title}</h3>
        <span className="muted">повні копії — знизу{weekly && ids && ' · тиждень показано за найгіршою ніччю'}</span>
        <button type="button" className="link" aria-expanded={table} onClick={() => setTable(!table)}>{table ? 'Сховати таблицю' : 'Показати таблицею'}</button>
      </div>
      <div className="chart-body">
        <div className="y-axis" aria-hidden="true"><span>{total}</span><span>{weekly && !ids ? 'ночей' : 'серверів'}</span><span>0</span></div>
        <div ref={ref} className="chart-plot" role="slider" tabIndex={0} aria-label={`${title} усіх серверів: стрілки міняють стовпчик, Enter обирає його періодом`} aria-valuemin={1} aria-valuemax={columns.length} aria-valuenow={index + 1} aria-valuetext={sentence(columns[index])} onKeyDown={onKey}>
          {width > 0 && (
            <svg width={width} height={HEIGHT} aria-hidden="true" onMouseLeave={() => setHover(null)}>
              <defs>
                <pattern id="p-partial" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect className="n-warn" width="2.5" height="4" /></pattern>
                <pattern id="p-failed" width="4" height="4" patternUnits="userSpaceOnUse"><rect className="n-fail" width="4" height="2.5" /><rect className="n-fail" width="2.5" height="4" /></pattern>
              </defs>
              {columns.map((n, i) => {
                let y = HEIGHT;
                return (
                  <g key={n.from} onMouseEnter={() => setHover(n.from)} onClick={() => { setSelected(n.from); whole(n); }}>
                    <title>{sentence(n)}</title>
                    <rect className={i === index || marked.includes(n.from) ? 'hit selected' : 'hit'} x={i * step} y={0} width={step} height={HEIGHT} />
                    {NIGHT_CLASSES.filter((c) => n.counts[c]).map((c) => {
                      const h = (n.counts[c] / total) * HEIGHT;
                      y -= h;
                      return <rect key={c} className={`c-${c}`} x={i * step + 1.5} y={y + 0.5} width={w} height={Math.max(2, h - 1)}
                        onClick={(e) => { e.stopPropagation(); setSelected(n.from); choose(n, c); }} />;
                    })}
                  </g>
                );
              })}
            </svg>
          )}
          <div className="axis" aria-hidden="true">
            <span>{nightShort(columns[0].from)}</span>
            <span>{nightShort(columns[Math.floor(columns.length / 2)].from)}</span>
            <span>{nightShort(columns[columns.length - 1].from)}</span>
          </div>
        </div>
      </div>
      <p className="chart-text" aria-live="polite">
        <b>{weekly ? `тиждень з ${nightShort(night.from)}` : nightLabel(night.from)}:</b>{' '}
        {NIGHT_CLASSES.filter((c) => c === 'full' || night.counts[c]).map((c, i) => (
          <Fragment key={c}>
            {i > 0 && ' · '}
            <button type="button" disabled={!night.counts[c]} onClick={() => choose(night, c)}>
              <i className={`key key-${c}`} aria-hidden="true" />
              {CLASS_TITLE[c]} {night.counts[c]}{c === 'full' && ` із ${night.total}`}
            </button>
          </Fragment>
        ))}
      </p>
      {table && (
        <div className="table-scroll" tabIndex={0} role="region" aria-label={`Таблиця: ${title}`}>
          <table className="night-table counts">
            <thead><tr><th>{weekly ? 'Тиждень з' : 'Ніч'}</th>{NIGHT_CLASSES.map((c) => <th key={c}>{CLASS_TITLE[c]}</th>)}</tr></thead>
            <tbody>
              {[...columns].reverse().map((n) => (
                <tr key={n.from}><td className="num">{nightShort(n.from)}</td>{NIGHT_CLASSES.map((c) => <td key={c} className="num">{n.counts[c]}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default function FleetProgress({ servers, selected, onPick }: { servers: MonitorServer[]; selected: boolean; onPick: (p: Pick) => void }) {
  const { period, nights, failed } = useStore();
  const rows = nights[ROWS_QUERY];
  const query = periodQuery(period);
  const own = nights[query];
  const chartKey = rows ? chartQuery(period, rows.latest) : ROWS_QUERY;
  const chart = nights[chartKey];
  const ids = new Set(servers.map((s) => s.id));
  if (!own || !chart) {
    return (
      <section className="panel progress" aria-label="Усі сервери">
        {failed.has(query) || failed.has(chartKey) || failed.has(ROWS_QUERY)
          ? <p className="error" role="alert">Не вдалося отримати дані ночей за цей період.</p>
          : <div className="skeleton" role="status" aria-label="Завантаження ночей"><i /><i /></div>}
      </section>
    );
  }
  return (
    <section className="panel progress" aria-labelledby="all-servers">
      <div className="progress-tonight">
        <h2 id="all-servers">{selected ? 'Відібрані сервери' : 'Усі сервери'} <span className="muted">{periodLabel(period, own.from, own.to)}{own.from !== own.to && ' · за найгіршим результатом'}{failed.has(query) && ' · дані застаріли'}</span></h2>
        <TonightRows data={own} selected={ids} onPick={onPick} />
      </div>
      <NightsChart data={chart} selected={selected ? ids : null} onPick={onPick} />
    </section>
  );
}
