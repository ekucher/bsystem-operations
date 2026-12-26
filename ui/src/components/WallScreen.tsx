import { useEffect, useState } from 'react';
import { getFleetNights } from '../api';
import { byUrgency, criticalKeys, nameOf, shownReasons } from '../fleet';
import { form, time } from '../fmt';
import { useStore } from '../store';
import { isTagFilter, matchesTags } from '../tags';
import type { MonitorServer } from '../types';
import { ROWS_QUERY } from '../useFleet';
import { useLoad } from '../useLoad';
import { TonightRows } from './FleetProgress';
import FleetStrip from './FleetStrip';
import { MonitorLine, SilentCard } from './Insights';
import { Illustration, ReasonIcon } from './marks';
import { answerText, RerunNote } from './MorningSummary';
import { TagSelection } from './Tags';

const reasonOf = (s: MonitorServer) => shownReasons(s)[0];

// Настінний екран: без контактів, позначок і кнопок дій.
export default function WallScreen({ version }: { version: string }) {
  const { overview, nights, updatedAt, offline, tagFilter } = useStore();
  const tonight = useLoad(() => getFleetNights(''), 'wall');
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 5000);
    return () => window.clearInterval(timer);
  }, []);
  const all = overview?.servers ?? [];
  const tagged = isTagFilter(tagFilter);
  const servers = all.filter((s) => matchesTags(s, tagFilter));
  const outside = all.filter((s) => !matchesTags(s, tagFilter) && s.group === 'action').length;
  const approved = servers.filter((s) => s.status === 'approved');
  const total = tagged ? approved.length : overview?.summary.total ?? 0;
  const fresh = tagged ? approved.filter((s) => s.copies.fresh).length : overview?.summary.fresh ?? 0;
  const rank = (s: MonitorServer) => (!s.copies.fresh ? 0 : criticalKeys(s).some((k) => k.startsWith('offsite:')) ? 1 : 2);
  const problems = servers.filter((s) => s.group === 'action').sort((a, b) => rank(a) - rank(b) || byUrgency(a, b));
  const silent = overview?.summary.silent ?? null;
  const cause = silent ? undefined : overview?.summary.commonCauses.find((c) => servers.some((s) => c.serverIds.includes(s.id)));
  const shown = problems.slice(0, cause || silent ? 7 : 8);
  const stale = !!overview && (offline || (updatedAt !== null && now - updatedAt > 120_000));
  const heading = !overview ? (offline ? 'Дані не завантажено' : 'Завантаження…')
    : !all.length ? 'Серверів ще немає'
    : tagged && servers.length === 0 ? 'Серверів за відбором немає'
    : tagged ? `Серед відібраних: ${answerText(total, fresh).replace(/^С/, 'с')}` : answerText(total, fresh);
  return (
    <main className="wall" id="content" tabIndex={-1}>
      {stale && <p className="wall-stale" role="alert">{updatedAt ? `Дані на ${time(updatedAt)}. ` : ''}Монітор не відповідає, стан серверів міг змінитися.</p>}
      <div className="wall-top">
        <h1>{heading}</h1>
        <div className="wall-clock">
          <span className="num">{time(now)}</span>
          <small>Оновлено {updatedAt ? time(updatedAt) : '—'}</small>
        </div>
      </div>
      <TagSelection outside={outside} plain />
      <SilentCard silent={silent} />
      {cause && <p className="wall-cause"><strong>{cause.title}: {cause.serverIds.length} із {cause.total}.</strong> Схоже на спільну причину.</p>}
      {overview && <FleetStrip servers={servers} rows={nights[ROWS_QUERY]} height={140} maxBar={200} />}
      {all.length > 0 && tonight.data && <TonightRows data={tonight.data} selected={new Set(servers.map((s) => s.id))} />}
      <RerunNote servers={servers} plain />
      {overview && problems.length === 0 && total > 0 && fresh === total && !stale && <p className="wall-calm"><Illustration calm size={160} />Усе гаразд, діяти не треба</p>}
      {problems.length > 0 && (
        <ul className="wall-list">
          {shown.map((s) => (
            <li key={s.id}>
              {reasonOf(s) && <ReasonIcon reason={reasonOf(s)} />}
              <strong title={nameOf(s)}>{nameOf(s)}</strong>
              <span>{reasonOf(s)?.text}</span>
              <span className="visually-hidden">{s.copies.fresh ? 'копія свіжа' : 'свіжої копії немає'}</span>
            </li>
          ))}
        </ul>
      )}
      <MonitorLine version={version} />
      <div className="wall-foot">
        <span>{problems.length > shown.length && `ще ${problems.length - shown.length} ${form(problems.length - shown.length, 'сервер', 'сервери', 'серверів')}`}</span>
        <a href="#/">Вийти з настінного екрана</a>
      </div>
    </main>
  );
}
