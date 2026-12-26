import { useState } from 'react';
import { activeAck, nameOf } from '../fleet';
import { age } from '../fmt';
import { IconChevronRight, IconNoNetwork, IconWarning } from '../icons';
import type { Pick } from '../progress';
import { useStore } from '../store';
import type { CommonCause, FleetSummary, MonitorServer } from '../types';

export function SinceYesterday({ servers, onPick }: { servers: MonitorServer[]; onPick: (p: Pick) => void }) {
  const count = (value: 'new' | 'ongoing' | 'resolved') => servers.filter((s) => s.since === value).length;
  const item = (value: 'new' | 'ongoing' | 'resolved', label: string) => {
    const n = count(value);
    return n ? <button type="button" className="link" onClick={() => onPick({ kind: 'since', value })}>{label} {n}</button> : <span className="muted">{label} 0</span>;
  };
  if (!count('new') && !count('ongoing') && !count('resolved')) return <span />;
  return <p className="since">З учора: {item('new', 'нових проблем')} · {item('ongoing', 'досі не вирішено')} · {item('resolved', 'вирішено')}</p>;
}

// servers — відібрані; числа причини — з відповіді, по всьому парку.
export function CauseCard({ cause, servers }: { cause: CommonCause; servers: MonitorServer[] }) {
  const { admin, offline, openTake } = useStore();
  const [open, setOpen] = useState(false);
  const list = servers.filter((s) => cause.serverIds.includes(s.id));
  const grouped = new Set(cause.groupedServerIds);
  const free = list.filter((s) => grouped.has(s.id) && !activeAck(s));
  return (
    <section className="insight" aria-label="Спільна причина">
      <IconWarning />
      <div className="insight-text">
        <p><strong>{cause.title}: {cause.serverIds.length} із {cause.total}.</strong> Схоже на спільну причину: перевірте приймальну сторону, перш ніж звертатися до закладів.</p>
        <div className="buttons">
          <button type="button" className="btn" aria-expanded={open} onClick={() => setOpen(!open)}><IconChevronRight />{open ? 'Згорнути' : `Показати ${list.length}`}</button>
          {admin && free.length > 0 && <button type="button" className="btn btn-primary" disabled={offline} onClick={() => openTake(...free)}>Взяти всі в роботу ({free.length})</button>}
        </div>
        {open && (
          <ul className="insight-list">
            {list.map((s) => (
              <li key={s.id}>
                <a className="org-name" href={`#/server/${s.id}`}>{nameOf(s)}</a>
                <span className="muted">
                  {s.hostname}
                  {!grouped.has(s.id) && ' · є ще інша проблема, лишається окремим рядком'}
                  {activeAck(s) && ` · в роботі: ${activeAck(s)!.by}`}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

export function SilentCard({ silent }: { silent: FleetSummary['silent'] }) {
  if (!silent) return null;
  return (
    <section className="insight" role="alert">
      <IconNoNetwork />
      <p className="insight-text"><strong>Мовчать {silent.silent} із {silent.total}: спершу перевірте мережу монітора.</strong> Немає сигналу не означає, що копії немає.</p>
    </section>
  );
}

// Межа того, що монітор знає.
export function MonitorLine({ version }: { version: string }) {
  const { overview, offline } = useStore();
  const last = overview?.summary.lastSignalAt;
  return (
    <p className="monitor-line">
      {overview && <span>Останній сигнал від серверів: {last ? `${age(last)} тому` : 'ще не було'}</span>}
      {offline && <span>монітор зараз не відповідає</span>}
      <span>BRAVO Монітор {version}</span>
    </p>
  );
}
