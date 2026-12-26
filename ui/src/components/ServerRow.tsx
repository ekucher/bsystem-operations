import { useEffect, useState } from 'react';
import { acceptParts, approveServer, getCard } from '../api';
import { activeAck, lastRunFailed, mainProblem, nameOf, rerunFailed, RERUN_TEXT } from '../fleet';
import { age, form, stamp, time } from '../fmt';
import { IconChevronRight, IconCritical, IconServer, IconSuccess, IconWarning } from '../icons';
import { lastCopyNight, nightsOfServer } from '../progress';
import { useStore } from '../store';
import type { MonitorServer, Run, ServerCard, Severity } from '../types';
import { ROWS_QUERY } from '../useFleet';
import { ProductMark, ReasonIcon } from './marks';
import NightMatrix, { summaryOfNights } from './NightMatrix';
import { Stages } from './StageList';
import { RowTags } from './Tags';

export let lastOpened: string | null = null;
export const forgetOpened = (): void => { lastOpened = null; };
const remember = (id: string) => () => { lastOpened = id; };

const STATE_ICON = { ok: IconSuccess, warning: IconWarning, error: IconCritical };
const RESULT_TEXT = { ok: 'готово', warning: 'є зауваження', error: 'збій' };
type State = keyof typeof STATE_ICON;
const stateOf = (severity: Severity): State => (severity === 'SUCCESS' ? 'ok' : severity === 'WARNING' ? 'warning' : 'error');

function StateIcon({ state, label, text }: { state: State | null; label: string; text?: string }) {
  if (!state) return <span className="dash"><span aria-hidden="true">—</span><span className="visually-hidden">{label}: невідомо. </span></span>;
  const Icon = STATE_ICON[state];
  return <span className={`run-state run-${state}`}><Icon /><span className="visually-hidden">{label}: {text ?? RESULT_TEXT[state]}. </span></span>;
}

// Остання успішна копія — у рядку, останнє обслуговування — у подробицях.
function CopyLine({ server }: { server: MonitorServer }) {
  const { nights } = useStore();
  if (server.status === 'pending') return <span className="muted">—</span>;
  const rows = nights[ROWS_QUERY];
  const good = server.copies.localOkAt;
  // Невдалий останній запуск, стара копія й відмова хмари в повторному запуску не виглядають як «готово».
  const failed = server.attention.some((a) => a.key.startsWith('backup:failed'));
  const missing = !server.copies.fresh && (!!good || server.attention.some((a) => a.key === 'backup:first' && a.level === 'critical'));
  const refused = server.attention.some((a) => a.key.startsWith('offsite:'));
  const night = rows ? lastCopyNight(rows, server.id) : null;
  const copy: { state: State | null; label: string; text?: string } = failed ? { state: 'error', label: 'останній запуск копії' }
    : missing ? { state: 'error', label: 'копія', text: 'свіжої немає' }
    : refused && night !== 'error' ? { state: 'warning', label: 'останній запуск копії', text: 'копію поза сервером не прийнято' }
    : { state: night, label: 'остання ніч' };
  return (
    <>
      <span className="run-line">
        <StateIcon {...copy} />
        <span>{good ? <>Остання копія <span className="num" title={stamp(good)}>{age(good)} тому</span></> : 'Копії ще не було'}</span>
      </span>
      {lastRunFailed(server) && <span className="run-note">{rerunFailed(server) ? RERUN_TEXT : 'Останній запуск копії не вдався'}</span>}
    </>
  );
}

function MaintenanceLine({ server }: { server: MonitorServer }) {
  const run = server.latestByCategory.maintenance;
  // Підсумок обслуговування з відповіді, якщо API його вже дає: там є час початку й немає пропущених запусків.
  const done = server.maintenance !== undefined
    ? server.maintenance && { state: server.maintenance.outcome, at: server.maintenance.startedAt ?? server.maintenance.finishedAt }
    : run && { state: stateOf(run.severity), at: run.occurredAt };
  return (
    <span className="run-line">
      <StateIcon state={done ? done.state : null} label="обслуговування" />
      <span>Обслуговування <span className="num">{done ? stamp(done.at) : 'ще не було'}</span></span>
    </span>
  );
}

function RunSection({ title, run, none }: { title: string; run: Run | null; none: string }) {
  return (
    <section>
      <h3>{title}{run && `: ${stamp(run.finishedAt)}`}</h3>
      {!run ? <p className="muted">{none}</p>
        : !run.stages ? <p className="muted">Немає подробиць: подію вже видалено.</p>
        : <Stages stages={run.stages} />}
    </section>
  );
}

// Етапи тягнуться з картки сервера лише коли рядок розгорнули.
function RowDetail({ server, latest }: { server: MonitorServer; latest: string | null }) {
  const { nights } = useStore();
  const [data, setData] = useState<ServerCard | null>(null);
  const [error, setError] = useState(false);
  const stamps = `${server.latestByCategory.backup?.occurredAt} ${server.latestByCategory.maintenance?.occurredAt}`;
  useEffect(() => {
    let stale = false;
    getCard(server.id).then(
      (value) => { if (!stale) { setData(value); setError(false); } },
      () => { if (!stale) setError(true); },
    );
    return () => { stale = true; };
  }, [server.id, stamps]);
  const strip = nights[ROWS_QUERY] ? nightsOfServer(nights[ROWS_QUERY], server.id).slice(-14) : [];
  const old = !!latest && server.bravo_version !== null && server.bravo_version !== latest;
  return (
    <div className="row-detail" id={`d-${server.id}`}>
      <div className="row-facts">
        <span className="muted">{server.hostname} · {server.product_type === 'LIMS' ? 'LIMS' : 'VetOffice'}{server.bravo_version && ` · ${old ? 'стара версія ' : ''}${server.bravo_version}`}</span>
        <MaintenanceLine server={server} />
        {strip.length > 0 && <span className="row-strip"><span className="muted">Останні {strip.length} ночей:</span> <NightMatrix nights={strip} height={20} /> <span className="muted" aria-hidden="true">{summaryOfNights(strip).replace(/^[^.]*\. /, '')}</span></span>}
      </div>
      {error && <p className="error" role="alert">{data ? 'Не вдалося оновити кроки: показано попередні.' : 'Не вдалося отримати кроки.'}</p>}
      {!data && !error && <p className="muted" role="status">Завантажуємо кроки…</p>}
      {data && (
        <>
          <RunSection title="Останній запуск копії" run={data.lastAttempt ?? data.lastBackup} none="Повної копії в даних монітора немає." />
          <RunSection title="Останнє обслуговування" run={data.lastMaintenance} none="Обслуговування ще не було." />
        </>
      )}
    </div>
  );
}

export function TakeControls({ server, primary }: { server: MonitorServer; primary?: boolean }) {
  const { openTake, admin, offline } = useStore();
  const ack = activeAck(server);
  if (ack) {
    const planned = ack.kind === 'planned';
    const text = planned ? `Планові роботи до ${stamp(ack.until)}` : `В роботі: ${ack.by}, ${time(ack.at)}`;
    return admin ? (
      <button type="button" className={planned ? 'btn btn-taken btn-planned' : 'btn btn-taken'} disabled={offline} onClick={() => openTake(server)} title={ack.note ?? undefined}>{text}</button>
    ) : (
      <span className="taken">{text}</span>
    );
  }
  // Закрита позначка не оживає: якщо проблема повернулася, її беруть у роботу заново.
  const old = server.acknowledgement?.inactiveReason === 'resolved' ? server.acknowledgement : null;
  const back = old?.newProblemKeys.some((k) => old.problemKeys.includes(k));
  const closed = old && <span className="taken muted">{server.group !== 'action' ? 'Справу закрито: проблема минула' : back ? 'Проблема повернулася' : 'Попередню справу закрито, це нова проблема'}</span>;
  if (!admin || server.group !== 'action') return closed || null;
  return (
    <>
      {closed}
      <button type="button" className={primary ? 'btn btn-primary' : 'btn'} disabled={offline} onClick={() => openTake(server)}>
        Взяти в роботу
      </button>
    </>
  );
}

function useAction() {
  const { refresh, notify } = useStore();
  const [busy, setBusy] = useState(false);
  const run = async (action: () => Promise<unknown>, done: string, failed: string) => {
    setBusy(true);
    try {
      await action();
      notify(done);
    } catch {
      notify(failed);
    }
    await refresh();
    setBusy(false);
  };
  return { busy, run };
}

export function AcceptParts({ server, onDone }: { server: MonitorServer; onDone?: () => void }) {
  const { offline } = useStore();
  const { busy, run } = useAction();
  return (
    <button type="button" className="link" disabled={offline || busy} onClick={() => void run(() => acceptParts(server.id), `Записано як норму: ${server.hostname}`, 'Не вдалося зберегти.').then(onDone)}>
      Так і має бути
    </button>
  );
}

// Рядок (широкий екран) і картка (телефон) — одна розмітка, різна сітка в CSS.
// named — у закладу кілька серверів, самої назви мало.
export default function ServerRow({ server, latest, named }: { server: MonitorServer; latest: string | null; named?: boolean }) {
  const { admin, offline } = useStore();
  const { busy, run } = useAction();
  const [open, setOpen] = useState(false);
  const { group } = server;
  const href = `#/server/${server.id}`;
  const link = (
    <a className="row-name" href={href} data-row={server.id} onClick={remember(server.id)} title={nameOf(server)}>
      {nameOf(server)}
    </a>
  );
  const more11 = server.status === 'pending' ? <span className="row-more" /> : (
    <button type="button" className="row-more" aria-expanded={open} aria-controls={`d-${server.id}`} aria-label={`Подробиці: ${nameOf(server)}`} onClick={() => setOpen(!open)}>
      <IconChevronRight />
    </button>
  );
  const facts = <span className="row-facts-line">{server.institution_name && <span className="num org-code">{server.institution_code}</span>}{(named || server.status === 'pending') && <span className="muted">{server.hostname}</span>}<RowTags tags={server.tags} /></span>;
  const detail = open && <RowDetail server={server} latest={latest} />;
  if (group === 'ok') {
    return (
      <li className="row row-quiet">
        <ProductMark server={server} />
        <div className="row-id">{link}{facts}</div>
        <span className="row-host muted">
          {server.copies.localOnly && <span className="only-here"><IconServer />Копія лише на цьому сервері</span>}
          {server.connection === 'off-hours' && 'вимкнено: сервер робочого часу'}
        </span>
        <div className="row-copy"><CopyLine server={server} /></div>
        {more11}
        {detail}
      </li>
    );
  }
  const { reasons, more } = mainProblem(server);
  return (
    <li className={`row row-${group}`}>
      <ProductMark server={server} />
      <div className="row-id">
        {link}
        {facts}
      </div>
      <ul className="row-reasons">
        {reasons.map((reason) => (
          <li key={reason.key} className={reason.level}>
            <ReasonIcon reason={reason} />
            <span>{reason.text}
              {reason.key === 'parts:less' && admin && <> <AcceptParts server={server} /></>}
            </span>
          </li>
        ))}
        {more > 0 && <li className="muted"><a href={href} onClick={remember(server.id)}>і ще {more} {form(more, 'зауваження', 'зауваження', 'зауважень')}</a></li>}
      </ul>
      <div className="row-copy">
        <CopyLine server={server} />
      </div>
      <div className="row-actions">
        {server.status === 'pending' ? (
          admin && (
            <button type="button" className="btn btn-primary" disabled={offline || busy} onClick={() => void run(() => approveServer(server.id), `Підтверджено: ${server.hostname}`, 'Не вдалося підтвердити сервер.')}>
              Підтвердити
            </button>
          )
        ) : (
          <TakeControls server={server} />
        )}
      </div>
      {more11}
      {detail}
    </li>
  );
}
