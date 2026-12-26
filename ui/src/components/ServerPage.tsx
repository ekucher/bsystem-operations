import { useEffect, useRef, useState } from 'react';
import { ApiError, approveServer, getCard } from '../api';
import { healthLine, lastRunFailed, nameOf, rerunFailed, RERUN_TEXT, shownReasons } from '../fleet';
import { age } from '../fmt';
import { IconChevronLeft, IconCritical, IconSuccess, IconWarning } from '../icons';
import type { TabId } from '../router';
import { useStore } from '../store';
import type { ServerCard } from '../types';
import { useLoad } from '../useLoad';
import { newestVersion } from '../version';
import About from './About';
import { Advice, TechDetails } from './Advice';
import ContactCard from './ContactCard';
import HistoryTab from './HistoryTab';
import LoadState from './Load';
import { ProductMark } from './marks';
import NightsPanel from './NightsPanel';
import RunCards from './RunCards';
import ScheduleTab from './ScheduleTab';
import ServerManage from './ServerManage';
import { AcceptParts, TakeControls } from './ServerRow';
import ServerTabs, { type TabDef } from './ServerTabs';
import ServicesTab from './ServicesTab';
import TagsCard from './TagsCard';

// Позначка вкладки: лише за частиною ключа до двокрапки; незнайома — на «Стані».
const TAB_OF: Record<string, TabId> = { service: 'services', offline: 'about', key: 'about', 'first-signal': 'about' };

function Card({ card, tab, reload }: { card: ServerCard; tab: TabId; reload: () => void }) {
  const { overview, admin, offline, refresh, notify } = useStore();
  const title = useRef<HTMLHeadingElement>(null);
  const [busy, setBusy] = useState(false);
  const { server } = card;
  useEffect(() => { title.current?.focus({ preventScroll: true }); }, [server.id]);

  const { group, copies } = server;
  const tone = server.status === 'pending' || server.status === 'revoked' ? 'warn' : !copies.fresh || group === 'action' ? 'bad' : group === 'review' ? 'warn' : 'good';
  const headline = server.status === 'pending' ? 'Очікує підтвердження'
    : server.status === 'revoked' ? 'Ключ відкликано'
    : !copies.fresh ? (!copies.localOkAt ? 'Повної копії в даних монітора немає' : rerunFailed(server) ? RERUN_TEXT : lastRunFailed(server) ? 'Останній запуск повної копії не дав' : `Свіжої копії немає ${age(copies.localOkAt)}`)
    : group === 'action' ? 'Свіжа копія є, але потрібна дія'
    : group === 'review' ? 'Свіжа копія є. Перегляньте зауваження' : copies.localOnly ? 'Копія лише на цьому сервері' : 'Свіжа копія є, зауважень немає';
  const problem = (tab: TabId): TabDef['problem'] => {
    const own = server.attention.filter((a) => (TAB_OF[a.key.split(':')[0]] ?? 'state') === tab);
    return own.some((a) => a.level === 'critical') ? 'critical' : own.length ? 'warning' : null;
  };
  const tabs: TabDef[] = ([['state', 'Стан'], ['services', 'Служби BRAVO'], ['schedule', 'Розклад'], ['about', 'Про сервер'], ['history', 'Історія']] as const)
    .map(([id, label]) => ({ id, label, problem: server.status === 'approved' ? problem(id) : null }));
  const siblings = overview?.servers.filter((s) => s.institution_code === server.institution_code).length ?? 1;
  const version = newestVersion(overview?.summary.versions ?? []);
  const reasons = shownReasons(server).filter((a) => a.text !== headline && a.key !== 'pending');
  const health = group === 'ok' && server.lastHealth ? healthLine(server.lastHealth) : null;
  const approve = async () => {
    setBusy(true);
    try {
      await approveServer(server.id);
      notify(`Підтверджено: ${server.hostname}`);
    } catch {
      notify('Не вдалося підтвердити сервер.');
    }
    await refresh();
    reload();
    setBusy(false);
  };

  return (
    <>
      <div className="server-head">
        <ProductMark server={server} />
        <div className="server-title">
          <h1 ref={title} tabIndex={-1}>{nameOf(server)}</h1>
          <p className="muted">
            {server.hostname} · <strong className="num org-code">{server.institution_code}</strong> · {server.product_type === 'LIMS' ? 'LIMS' : 'VetOffice'} · {server.server_profile === 'working-hours' ? 'робочого часу' : 'цілодобовий'} · Toolkit {server.bravo_version ?? 'невідомий'}
            {server.bravo_version && version && server.bravo_version !== version && ' (стара версія)'}
          </p>
        </div>
        <div className="server-buttons">
          {server.status === 'pending' && admin && (
            <button type="button" className="btn btn-primary" disabled={offline || busy} onClick={() => void approve()}>Підтвердити</button>
          )}
          <TakeControls server={server} primary />
          {server.status === 'approved' && card.lastBackup && <a className="btn" href={`#/server/${server.id}/recovery`}>Аварія: з чого відновлювати</a>}
          {admin && <ServerManage server={server} onChanged={reload} />}
        </div>
      </div>

      <div className={`status status-${tone}`}>
        {tone === 'bad' ? <IconCritical /> : tone === 'warn' ? <IconWarning /> : <IconSuccess />}
        <div>
          <p className="status-title">{headline}</p>
          {reasons.length > 0 && (
            <ul className="reasons">
              {reasons.map((a) => (
                <li key={a.key}>
                  <strong>{a.text}</strong>{a.key === 'parts:less' && admin && <> <AcceptParts server={server} onDone={reload} /></>}
                  <Advice meaning={a.meaning} action={a.action} />
                </li>
              ))}
            </ul>
          )}
          {health && <p>{health}</p>}
          {copies.localOnly && server.status === 'approved' && <p>{headline === 'Копія лише на цьому сервері' ? 'Копіювання поза сервер вимкнено в налаштуваннях.' : 'Копія лише на цьому сервері: копіювання поза сервер вимкнено.'}</p>}
          {server.connection === 'offline' && server.status === 'approved' && <p>Стан нижче може бути застарілим.</p>}
          {server.connection === 'off-hours' && <p>Вимкнено, сервер робочого часу. Це не збій.</p>}
          <TechDetails lines={reasons.flatMap((a) => (a.tech ? [a.tech] : []))} />
        </div>
      </div>

      <div className="server-layout">
        <ServerTabs tabs={tabs} active={tab} base={`#/server/${server.id}`}>
          {tab === 'state' && (
            <>
              {server.status !== 'pending' ? <RunCards card={card} /> : <p className="panel muted">Дані з’являться після підтвердження.</p>}
              <NightsPanel key={server.id} serverId={server.id} nights={card.nights} />
            </>
          )}
          {tab === 'services' && <ServicesTab serverId={server.id} />}
          {tab === 'schedule' && <ScheduleTab serverId={server.id} />}
          {tab === 'about' && <About card={card} />}
          {tab === 'history' && <HistoryTab server={server} />}
        </ServerTabs>
        <aside className="server-side">
          <ContactCard server={server} onSaved={reload} />
          <TagsCard server={server} onSaved={reload} />
          <a className="btn org-link" href={`#/org/${encodeURIComponent(server.institution_code)}`}>Заклад: усі сервери ({siblings})</a>
        </aside>
      </div>
    </>
  );
}

export default function ServerPage({ id, tab }: { id: string; tab: TabId }) {
  const load = useLoad(() => getCard(id), id);
  const missing = load.error instanceof ApiError && load.error.status === 404;
  return (
    <section className="server-page">
      <a className="back" href="#/"><IconChevronLeft />Огляд</a>
      {missing ? <div className="empty"><h1>Сервер не знайдено</h1><p>Можливо, його вилучено.</p></div> : <LoadState load={load} />}
      {load.data && !missing && <Card card={load.data} tab={tab} reload={load.reload} />}
    </section>
  );
}
