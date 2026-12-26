import { useState } from 'react';
import { nameOf } from '../fleet';
import { stamp } from '../fmt';
import { IconCritical, IconEye, IconSuccess } from '../icons';
import { useStore } from '../store';
import { compareVersions } from '../version';
import { matchesTags } from '../tags';
import type { MonitorServer } from '../types';
import { TagFilterMenu, TagSelection } from './Tags';

const obstacles = (s: MonitorServer): string[] => [
  ...(s.connection === 'offline' ? ['немає зв’язку'] : []),
  ...(!s.copies.fresh ? ['немає свіжої копії'] : []),
];
const lastCopy = (s: MonitorServer): string => `остання копія ${s.copies.localOkAt ? stamp(s.copies.localOkAt) : '—'}`;

export default function UpgradePage() {
  const { overview, tagFilter } = useStore();
  const [target, setTarget] = useState<string | null>(null);
  if (!overview) return null;
  const versions = overview.summary.versions.flatMap((v) => (v.version ? [v.version] : [])).sort((a, b) => compareVersions(b, a));
  const version = target ?? versions[0];
  const approved = overview.servers.filter((s) => s.status === 'approved' && matchesTags(s, tagFilter));
  const list = approved.filter((s) => s.bravo_version);
  const unknown = approved.filter((s) => !s.bravo_version);
  const outside = overview.servers.filter((s) => !matchesTags(s, tagFilter) && s.group === 'action').length;
  const done = version ? list.filter((s) => compareVersions(s.bravo_version!, version) >= 0) : [];
  const old = version ? list.filter((s) => compareVersions(s.bravo_version!, version) < 0) : [];
  const columns: { key: string; title: string; Icon: typeof IconEye; items: MonitorServer[]; note: (s: MonitorServer) => string }[] = [
    { key: 'fix', title: 'Спершу полагодити', Icon: IconCritical, items: old.filter((s) => obstacles(s).length > 0), note: (s) => `${s.bravo_version} · ${obstacles(s).join(', ')}` },
    { key: 'clear', title: 'Перешкод не видно', Icon: IconEye, items: old.filter((s) => obstacles(s).length === 0), note: (s) => `${s.bravo_version} · ${lastCopy(s)}` },
    { key: 'done', title: 'Уже оновлено', Icon: IconSuccess, items: done, note: (s) => `${s.bravo_version} · ${lastCopy(s)}` },
  ];
  return (
    <section className="upgrade">
      <h1>Оновлення версій</h1>
      <div className="filters">
        <label className="select">
          <span>Оновлюємо до версії</span>
          <select value={version ?? ''} onChange={(e) => setTarget(e.target.value)}>{versions.map((v) => <option key={v}>{v}</option>)}</select>
        </label>
        <TagFilterMenu />
      </div>
      <TagSelection outside={outside} />
      <p className="muted">Перевірено зв’язок і свіжу копію. Оновлення запускають на сервері, не тут.</p>
      <div className="columns">
        {columns.map((c) => (
          <section key={c.key} className={`panel column column-${c.key}`} aria-labelledby={`col-${c.key}`}>
            <h2 id={`col-${c.key}`}><c.Icon /> {c.title} <span className="muted">{c.items.length}</span></h2>
            {c.items.length === 0 ? <p className="muted">Немає серверів.</p> : (
              <ul>
                {c.items.slice(0, 30).map((s) => (
                  <li key={s.id}><a className="org-name" href={`#/server/${s.id}`}>{nameOf(s)}</a><span className="muted">{s.hostname} · {c.note(s)}</span></li>
                ))}
                {c.items.length > 30 && <li className="muted">ще {c.items.length - 30}: звузьте відбір тегом</li>}
              </ul>
            )}
          </section>
        ))}
      </div>
      {unknown.length > 0 && (
        <section className="panel" aria-labelledby="col-unknown">
          <h2 id="col-unknown">Версія невідома <span className="muted">{unknown.length}</span></h2>
          <ul className="actions-log">
            {unknown.slice(0, 30).map((s) => <li key={s.id}><a className="org-name" href={`#/server/${s.id}`}>{nameOf(s)}</a><span className="muted">{s.hostname}</span></li>)}
            {unknown.length > 30 && <li className="muted">ще {unknown.length - 30}: звузьте відбір тегом</li>}
          </ul>
        </section>
      )}
    </section>
  );
}
