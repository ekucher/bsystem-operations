import { useState } from 'react';
import { copyOverdue, nameOf, rerunFailed, RERUN_TEXT } from '../fleet';
import { age, form, time } from '../fmt';
import { IconRefresh } from '../icons';
import { useStore } from '../store';
import type { MonitorServer } from '../types';
import { Illustration } from './marks';

export function answerText(total: number, fresh: number): string {
  if (total === 0) return 'Свіжих копій поки немає';
  if (fresh === total) {
    return total === 1 ? 'Свіжа копія є на єдиному сервері' : `Свіжа копія є на всіх ${total} ${form(total, 'сервері', 'серверах', 'серверах')}`;
  }
  return `Свіжа копія є на ${fresh} із ${total} ${form(total, 'сервера', 'серверів', 'серверів')}`;
}

// Чому відповідь каже «1 із 2», а смуга ночі — «2 із 2 готово».
export function RerunNote({ servers, plain }: { servers: MonitorServer[]; plain?: boolean }) {
  const list = servers.filter(rerunFailed);
  if (!list.length) return null;
  const [first] = list;
  return <p className="rerun-note">{RERUN_TEXT}: {plain ? nameOf(first) : <a className="org-name" href={`#/server/${first.id}`}>{nameOf(first)}</a>}{list.length > 1 && ` і ще ${list.length - 1}`}.</p>;
}

// servers — відібрані (без відбору всі): числа ті самі, що й summary відповіді.
export default function MorningSummary({ servers, selected }: { servers: MonitorServer[]; selected: boolean }) {
  const { overview, updatedAt, offline, refresh } = useStore();
  const [busy, setBusy] = useState(false);
  const approved = servers.filter((s) => s.status === 'approved');
  const total = selected ? approved.length : overview!.summary.total;
  const fresh = selected ? approved.filter((s) => s.copies.fresh).length : overview!.summary.fresh;
  const action = selected ? servers.filter((s) => s.group === 'action').length : overview!.summary.groups.action;
  const pending = selected ? servers.filter((s) => s.status === 'pending').length : overview!.summary.pending;
  // Щойно підключений сервер без копії — лише коли справді прострочених немає.
  const late = approved.filter(copyOverdue);
  const worst = (late.length ? late : approved.filter((s) => !s.copies.localOkAt)).sort((a, b) => (a.copies.localOkAt ?? '').localeCompare(b.copies.localOkAt ?? ''))[0];
  const answer = answerText(total, fresh);
  const empty = selected && servers.length === 0;
  const main = action > 0 ? `Потрібна дія на ${action} із ${total} ${form(total, 'сервера', 'серверів', 'серверів')}` : answer;
  const heading = empty ? 'Серверів за відбором немає' : selected ? `Серед відібраних: ${main.charAt(0).toLocaleLowerCase('uk')}${main.slice(1)}` : main;
  // Спокійний вигляд — лише коли дані свіжі й діяти справді нічого.
  const calm = action === 0 && total > 0 && fresh === total && !selected && !offline;
  return (
    <section className={calm ? 'summary calm' : 'summary'} aria-labelledby="answer">
      {calm && <Illustration calm size={88} />}
      <div className="summary-head">
        <h1 id="answer"><span className="now">{offline ? 'було' : 'зараз'}</span>{' '}
          {heading}
          {offline && updatedAt && <small> станом на {time(updatedAt)}</small>}
        </h1>
        <div className="updated">
          <span>Оновлено {updatedAt ? time(updatedAt) : '—'}</span>
          <button type="button" className="btn" disabled={busy} onClick={() => { setBusy(true); void refresh().finally(() => setBusy(false)); }}>
            <IconRefresh />
            Оновити
          </button>
        </div>
      </div>
      {!empty && <p className="summary-sub">
        {action === 0 ? (
          <>{selected ? 'Серед відібраних діяти не треба.' : calm ? 'Усе гаразд, діяти не треба.' : 'Серверів із критичними проблемами немає.'}</>
        ) : (
          <>
            {answer}.
            {worst && (
              <>
                {' '}Найдовше без копії: <a className="org-name" href={`#/server/${worst.id}`}>{nameOf(worst)}</a>
                {worst.copies.localOkAt ? `, ${age(worst.copies.localOkAt)}.` : ', копії ще не було.'}
              </>
            )}
          </>
        )}
        {pending > 0 && (
          <span className="muted"> Не враховано: {pending} {form(pending, 'очікує', 'очікують', 'очікують')} підтвердження.</span>
        )}
      </p>}
      {!empty && <RerunNote servers={servers} />}
    </section>
  );
}
