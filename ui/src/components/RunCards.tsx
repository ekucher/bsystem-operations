import { age, stamp, year } from '../fmt';
import { IconArchive, IconClock, IconCloudUp, IconCritical, IconFolder, IconServer, IconSuccess, IconWrench } from '../icons';
import type { BackupRun, CopyState, MaintenanceRun, RunStage, ServerCard } from '../types';
import { NIGHT_TEXT } from './NightBar';
import StageList, { duration, stageSummary, usePhone } from './StageList';

const fullStamp = (iso: string): string => stamp(iso).replace(',', `.${year(iso)},`);

// Де лежить копія. Зелений лише свіжий результат: стара копія сіра й завжди з датою та віком.
export function Place({ Type, label, at, state, staleHours }: { Type: typeof IconServer; label: string; at: string | null; state: CopyState; staleHours: number }) {
  const old = !!at && Date.now() - Date.parse(at) > staleHours * 3_600_000;
  const look = state === 'failed' ? 'bad' : state === 'off' || !at ? 'none' : old || state === 'unknown' ? 'old' : 'fresh';
  const when = at ? `${stamp(at)} · ${age(at)} тому` : '';
  return (
    <li className={`place place-${look}`}>
      <span className="place-name"><Type />{label}</span>
      <span className="place-state">
        {look === 'bad' ? <IconCritical /> : look === 'fresh' ? <IconSuccess /> : look === 'old' ? <IconClock /> : null}
        <span>
          {state === 'off' ? 'вимкнено в налаштуваннях'
            : state === 'failed' ? `цю копію не прийнято${at ? `; востаннє передано ${when}` : ''}`
            : !at ? 'немає даних'
            : state === 'unknown' ? `стан останнього прогону невідомий; востаннє ${when}`
            : state === 'warning' ? `${when}, з попередженням` : when}
        </span>
      </span>
    </li>
  );
}

// ofLastCopy: місця саме останньої повної копії; інакше — поточний стан місць.
export function Places({ card, ofLastCopy = false }: { card: ServerCard; ofLastCopy?: boolean }) {
  const { copies } = card.server;
  const hours = card.backupOverdueHours;
  // Пізніший запуск упав: куди дійшла саме ця копія, каже її власний прогін.
  const { sftp, smb } = ofLastCopy && card.lastAttempt && card.lastBackup ? card.lastBackup : { sftp: copies.sftp.state, smb: copies.smb.state };
  return (
    <ul className="places">
      <Place Type={IconServer} label="На сервері" at={copies.localOkAt} state="ok" staleHours={hours} />
      <Place Type={IconCloudUp} label="SFTP" at={copies.sftp.at} state={sftp} staleHours={hours} />
      <Place Type={IconFolder} label="Мережева папка" at={copies.smb.at} state={smb} staleHours={hours} />
    </ul>
  );
}

// На телефоні етапи прогону без відхилень згорнуто під підсумком; на ширшому екрані видно всі.
function Stages({ stages, columns }: { stages: RunStage[] | null; columns?: boolean }) {
  const phone = usePhone();
  if (!stages) return <p className="muted">Подробиць етапів уже немає.</p>;
  if (phone) {
    const bad = stages.filter((s) => s.status === 'error' || s.status === 'warning');
    return (
      <>
        {bad.length > 0 && <StageList stages={bad} />}
        <details className="stage-more">
          <summary>Усі етапи: {stageSummary(stages)}</summary>
          <StageList stages={stages} />
        </details>
      </>
    );
  }
  return <><p className="muted stage-total">{stageSummary(stages)}</p><StageList stages={stages} columns={columns} /></>;
}

const parts = (run: BackupRun): string => (run.enabled === null ? 'кількість частин невідома' : `частин ${run.published ?? '?'} з ${run.enabled}`);
const took = (ms: number | null, word: string): string => (ms === null ? '' : ` · ${word} ${duration(ms)}`);

function FailedCard({ run }: { run: BackupRun }) {
  const stages = run.stages ?? [];
  const bad = stages.filter((s) => s.status === 'error' || s.status === 'warning');
  return (
    <section className="panel run-card run-failed" aria-labelledby="card-failed">
      <h2 id="card-failed"><IconCritical /> Останній запуск: {stamp(run.finishedAt)}, {NIGHT_TEXT[run.outcome]}</h2>
      {run.reasons.length > 0 && <ul>{run.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>}
      {bad.length > 0 && <StageList stages={bad} />}
      {stages.length > 0 && (
        <details className="stage-more">
          <summary>Усі етапи ({stages.length}): {stageSummary(stages)}</summary>
          <StageList stages={stages} />
        </details>
      )}
    </section>
  );
}

function BackupCard({ card }: { card: ServerCard }) {
  const run = card.lastBackup;
  return (
    <section className="panel run-card card-good" aria-labelledby="card-backup">
      <h2 id="card-backup"><IconArchive /> Остання успішна копія</h2>
      {!run ? <p>Повної копії в даних монітора немає.</p> : (
        <>
          <p className="run-when"><strong className="num">{fullStamp(run.finishedAt)}</strong> <span className="muted">{age(run.finishedAt)} тому{took(run.durationMs, 'тривала')}</span></p>
          <p className="muted">ID <span className="num">{run.generationId ?? 'невідомий'}</span> · {parts(run)}{run.outcome !== 'ok' && ` · ${NIGHT_TEXT[run.outcome]}`}</p>
          <Places card={card} ofLastCopy />
          <Stages stages={run.stages} columns />
        </>
      )}
    </section>
  );
}

const RESULT: Record<MaintenanceRun['outcome'], string> = { ok: 'готово', warning: 'з попередженням', error: 'з помилкою' };

function MaintenanceCard({ run, ok }: { run: MaintenanceRun | null; ok: MaintenanceRun | null }) {
  const at = run && (run.startedAt ?? run.finishedAt);
  return (
    <section className="panel run-card card-maint" aria-labelledby="card-maint">
      <h2 id="card-maint"><IconWrench /> Останнє обслуговування</h2>
      {!run ? <p>Обслуговування в даних монітора немає.</p> : (
        <>
          <p className="run-when"><strong className="num">{fullStamp(at!)}</strong> <span className="muted">{age(at!)} тому{took(run.durationMs, 'тривало')}</span></p>
          <p className={`run-result result-${run.outcome}`}>Результат: {RESULT[run.outcome]}{run.outcome === 'error' && <span className="last-ok"> · {ok ? `Останнє успішне: ${stamp(ok.finishedAt)} · ${age(ok.finishedAt)} тому` : 'Успішного обслуговування в історії немає.'}</span>}</p>
          {run.reasons.length > 0 && <ul>{run.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>}
          <Stages stages={run.stages} />
        </>
      )}
    </section>
  );
}

export default function RunCards({ card }: { card: ServerCard }) {
  const failed = card.lastAttempt;
  return (
    <div className={failed ? 'run-cards has-failed' : 'run-cards'}>
      {failed && <FailedCard run={failed} />}
      <BackupCard card={card} />
      <MaintenanceCard run={card.lastMaintenance} ok={card.lastMaintenanceOk} />
    </div>
  );
}
