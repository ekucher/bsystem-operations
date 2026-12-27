import { age, stamp, year } from '../fmt';
import { IconArchive, IconClock, IconCloudUp, IconCritical, IconNetFolder, IconServer, IconSuccess, IconWarning, IconWrench } from '../icons';
import type { BackupRun, CopyState, MaintenanceRun, Run, ServerCard } from '../types';
import { NIGHT_TEXT } from './NightBar';
import { TechDetails } from './Advice';
import { duration, isBadStage, Stages } from './StageList';

const fullStamp = (iso: string): string => stamp(iso).replace(',', `.${year(iso)},`);

// Де лежить копія. Зелені свіжий результат і «копія є» під датою з віком у
// заголовку; інша стара копія сіра й завжди з власною датою та віком.
// headAt — час, уже названий у заголовку: удруге його не показуємо. done —
// що сказати замість «копія є», коли теперішня наявність файлу невідома.
export function Place({ Type, label, at, state, staleHours, headAt = null, done = 'копія є' }: { Type: typeof IconServer; label: string; at: string | null; state: CopyState; staleHours: number; headAt?: string | null; done?: string }) {
  const same = !!at && !!headAt && stamp(at) === stamp(headAt);
  const old = !!at && Date.now() - Date.parse(at) > staleHours * 3_600_000;
  const look = state === 'failed' ? 'bad' : state === 'off' || !at ? 'none' : state === 'warning' ? 'warn' : state === 'unknown' || (old && !same) ? 'old' : 'fresh';
  const when = at ? `${stamp(at)} · ${age(at)} тому` : '';
  return (
    <li className={`place place-${look}`}>
      <span className="place-name"><Type />{label}</span>
      <span className="place-state">
        {look === 'bad' ? <IconCritical /> : look === 'warn' ? <IconWarning /> : look === 'fresh' ? <IconSuccess /> : look === 'old' ? <IconClock /> : null}
        <span>
          {state === 'off' ? 'вимкнено в налаштуваннях'
            : state === 'failed' ? `цю копію не прийнято${at ? `; востаннє передано ${when}` : ''}`
            : !at ? 'немає даних'
            : state === 'unknown' ? `результат останнього запуску невідомий; востаннє ${when}`
            : state === 'warning' ? `${same ? done : when}, є зауваження` : same ? done : when}
        </span>
      </span>
    </li>
  );
}

// ofLastCopy: місця саме останньої повної копії; інакше — поточний стан місць.
export function Places({ card, ofLastCopy = false }: { card: ServerCard; ofLastCopy?: boolean }) {
  const { copies } = card.server;
  const hours = card.backupOverdueHours;
  const headAt = ofLastCopy ? card.lastBackup?.finishedAt ?? null : null;
  // Пізніший запуск упав: куди дійшла саме ця копія, каже її власний прогін.
  const { sftp, smb } = ofLastCopy && card.lastAttempt && card.lastBackup ? card.lastBackup : { sftp: copies.sftp.state, smb: copies.smb.state };
  return (
    <ul className="places">
      <Place Type={IconServer} label="На сервері" at={copies.localOkAt} state="ok" staleHours={hours} headAt={headAt} />
      <Place Type={IconCloudUp} label="Хмара" at={copies.sftp.at} state={sftp} staleHours={hours} headAt={headAt} />
      <Place Type={IconNetFolder} label="Мережева папка" at={copies.smb.at} state={smb} staleHours={hours} headAt={headAt} />
    </ul>
  );
}

// Причини словами, якщо їх не видно з кроків; далі кроки й подробиці.
function RunBody({ run, id, columns }: { run: Run; id?: string | null; columns?: boolean }) {
  return (
    <>
      {!run.stages?.some(isBadStage) && run.reasons.length > 0 && <ul>{run.reasons.map((r) => <li key={r}>{r}</li>)}</ul>}
      <Stages stages={run.stages} columns={columns} />
      <TechDetails lines={[...(id ? [<>ID копії: <span className="num">{id}</span></>] : []), ...(run.tech ?? [])]} />
    </>
  );
}

const parts = (run: BackupRun): string => (run.enabled === null ? 'кількість частин невідома' : `частин ${run.published ?? '?'} з ${run.enabled}`);
const took = (ms: number | null, word: string): string => (ms === null ? '' : ` · ${word} ${duration(ms)}`);

function FailedCard({ run }: { run: BackupRun }) {
  return (
    <section className="panel run-card run-failed" aria-labelledby="card-failed">
      <h2 id="card-failed"><IconCritical /> Останній запуск: {stamp(run.finishedAt)}, {NIGHT_TEXT[run.outcome]}</h2>
      <RunBody run={run} id={run.generationId} />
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
          <p className="muted">{parts(run)}{run.outcome !== 'ok' && ` · ${NIGHT_TEXT[run.outcome]}`}</p>
          <Places card={card} ofLastCopy />
          <RunBody run={run} id={run.generationId} columns />
        </>
      )}
    </section>
  );
}

const RESULT: Record<MaintenanceRun['outcome'], string> = { ok: 'готово', warning: 'виконано, є зауваження', error: 'збій' };

function MaintenanceCard({ run, ok }: { run: MaintenanceRun | null; ok: MaintenanceRun | null }) {
  const at = run && (run.startedAt ?? run.finishedAt);
  return (
    <section className="panel run-card card-maint" aria-labelledby="card-maint">
      <h2 id="card-maint"><IconWrench /> Останнє обслуговування</h2>
      {!run ? <p>Обслуговування в даних монітора немає.</p> : (
        <>
          <p className="run-when"><strong className="num">{fullStamp(at!)}</strong> <span className="muted">{age(at!)} тому{took(run.durationMs, 'тривало')}</span></p>
          <p className={`run-result result-${run.outcome}`}>Результат: {RESULT[run.outcome]}{run.outcome === 'error' && <span className="last-ok"> · {ok ? `Останнє успішне: ${stamp(ok.finishedAt)} · ${age(ok.finishedAt)} тому` : 'Успішного обслуговування в історії немає.'}</span>}</p>
          <RunBody run={run} />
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
