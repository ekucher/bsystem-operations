import { useState } from 'react';
import { ApiError, getRecovery } from '../api';
import { age, lowerFirst, stamp, time } from '../fmt';
import { IconChevronLeft, IconCloudUp, IconCopy, IconNetFolder, IconServer } from '../icons';
import { useStore } from '../store';
import type { Recovery } from '../types';
import { useLoad } from '../useLoad';
import LoadState from './Load';
import { Place } from './RunCards';

function Command({ text }: { text: string }) {
  const [state, setState] = useState('');
  const copy = () => {
    const done = navigator.clipboard?.writeText(text) ?? Promise.reject(new Error('clipboard'));
    done.then(() => setState('Скопійовано'), () => setState('Виділіть і скопіюйте вручну'));
  };
  return (
    <div className="command">
      <code>{text}</code>
      <button type="button" className="btn no-print" onClick={copy}><IconCopy />Копіювати</button>
      <span role="status" className="muted no-print">{state}</span>
    </div>
  );
}

const sent = (state: Recovery['copies'][number]['sftp']): boolean => state === 'ok' || state === 'warning';
const where = (c: Recovery['copies'][number]): string => ['на сервері', sent(c.sftp) && 'хмара', sent(c.smb) && 'мережева папка'].filter(Boolean).join(' · ');
const ID = /^\d{8}_\d{6}(?:_\d+)?$/;

function Sheet({ data, at }: { data: Recovery; at: number }) {
  const [latest, ...older] = data.copies;
  const s = data.server;
  // Ідентифікатор потрапляє в команду, тож лише очікуваного вигляду.
  const gen = latest && ID.test(latest.generationId ?? '') ? latest.generationId : null;
  const failed = data.lastFailedRun;
  return (
    <>
      <div className="server-head">
        <div className="server-title">
          <h1>Аварія: з чого відновлювати</h1>
          <p><strong>{s.institutionName ?? `Заклад ${s.institutionCode}`}</strong> · {s.hostname} · {s.institutionCode}</p>
          <p className="muted">Дані монітора на {stamp(at)}.</p>
        </div>
        <button type="button" className="btn no-print" onClick={() => window.print()}>Надрукувати</button>
      </div>
      {!latest ? (
        <div className="panel"><p>Повної копії в даних монітора немає. Перевірте на сервері кроком 1.</p><Command text={'.\\BRAVO_DATA_RESTORE.ps1 -ListGenerations'} /></div>
      ) : (
        <>
          <div className="panel recovery-main">
            <h2>Остання повна копія</h2>
            <p className="run-when"><strong className="num">{stamp(latest.finishedAt)}</strong> <span>({age(latest.finishedAt)} тому)</span></p>
            <p><strong>{latest.dataAt ? `Дані повернуться на ${stamp(latest.dataAt)}.` : 'Час, на який повернуться дані, невідомий.'}</strong> Роботу після цього часу з копії не відновити.</p>
            {failed && <p className="error">Пізніший запуск {stamp(failed.finishedAt)} повної копії не дав{failed.reason && `: ${lowerFirst(failed.reason)}`}.</p>}
            <p className="muted">ID {latest.generationId || 'невідомий'} · {latest.enabled === null ? 'кількість частин невідома' : `частин ${latest.published ?? '?'} з ${latest.enabled}`}</p>
            <ul className="places">
              <Place Type={IconServer} label="На сервері" at={latest.finishedAt} state="ok" staleHours={30} headAt={latest.finishedAt} done="створено" />
              <Place Type={IconCloudUp} label="Хмара" at={sent(latest.sftp) ? latest.finishedAt : null} state={latest.sftp} staleHours={30} headAt={latest.finishedAt} done="передано" />
              <Place Type={IconNetFolder} label="Мережева папка" at={sent(latest.smb) ? latest.finishedAt : null} state={latest.smb} staleHours={30} headAt={latest.finishedAt} done="передано" />
            </ul>
            <p className="muted">За звітом сервера. Чи файл досі є, монітор не знає: перевірте кроком 1.</p>
            {data.baza.map((b) => (
              <p key={b.component}><strong>Резервна копія {b.component} зберігається окремо:</strong> на сервері {b.localAt ? stamp(b.localAt) : 'немає даних'}; у хмарі {b.sftpAt ? stamp(b.sftpAt) : 'немає даних'}.</p>
            ))}
          </div>
          <div className="panel">
            <h2>Попередні повні копії</h2>
            <ul className="older">
              {older.map((c) => (
                <li key={c.generationId}><span className="num">{stamp(c.finishedAt)}</span><span className="num muted">{c.generationId}</span><span className="muted">{where(c)}</span></li>
              ))}
              {older.length === 0 && <li className="muted">Інших повних копій у даних немає.</li>}
            </ul>
          </div>
          <div className="panel">
            <h2>Кроки</h2>
            <p className="muted">Команди виконує людина на сервері закладу, з каталогу комплекту BRAVO. Монітор нічого не запускає.</p>
            <ol className="recovery-steps">
              <li>Подивіться, які копії справді є.
                <Command text={'.\\BRAVO_DATA_RESTORE.ps1 -ListGenerations'} />
                {latest.sftp !== 'off' && <><p>Те саме в хмарі (SFTP — це хмара):</p><Command text={'.\\BRAVO_DATA_RESTORE.ps1 -ListGenerations -Source SFTP'} /></>}
              </li>
              {!gen && <li>ID цієї копії незвичного вигляду, тому команд із ним тут немає: візьміть ID зі списку з кроку 1.</li>}
              {gen && <li>Перевірте копію, нічого не змінюючи.<Command text={`.\\BRAVO_RESTORE_TEST.ps1 -GenerationId "${gen}"`} /></li>}
              {gen && <li>Розпакуйте в порожній каталог і подивіться на дані.<Command text={`.\\BRAVO_DATA_RESTORE.ps1 -GenerationId "${gen}" -Mode OutOfPlace -TargetPath "D:\\RESTORE_CHECK"`} />
                {sent(latest.sftp) && (
                  <>
                    <p>Якщо копії на сервері немає, беріть із хмари (SFTP — це хмара):</p>
                    <Command text={`.\\BRAVO_DATA_RESTORE.ps1 -GenerationId "${gen}" -Source SFTP -StagingPath "D:\\RESTORE_STAGING" -Mode OutOfPlace -TargetPath "D:\\RESTORE_CHECK"`} />
                  </>
                )}
                {sent(latest.smb) && <p className="muted">Параметр -Source приймає лише Local (сервер) або SFTP (хмара): файли з мережевої папки спершу скопіюйте на сервер.</p>}
              </li>}
              <li>Повернення даних у робочі каталоги — лише за OPERATIONS.md, розділ «Відновлення на чистий сервер».</li>
            </ol>
          </div>
        </>
      )}
      <div className="panel">
        <h2>Контакт закладу</h2>
        {data.contact ? <p>{data.contact.name}{data.contact.role && `, ${data.contact.role}`} · <a href={`tel:${data.contact.phone.replace(/[^\d+]/g, '')}`}>{data.contact.phone}</a></p> : <p className="muted">Контакт не вказано.</p>}
      </div>
    </>
  );
}

export default function RecoveryPage({ id }: { id: string }) {
  const load = useLoad(() => getRecovery(id), id);
  const { offline, updatedAt } = useStore();
  const missing = load.error instanceof ApiError && load.error.status === 404;
  return (
    <section className="recovery">
      <a className="back no-print" href={`#/server/${id}`}><IconChevronLeft />Сервер</a>
      {missing ? <div className="empty"><h1>Сервер не знайдено</h1></div> : <LoadState load={load} />}
      {offline && updatedAt && <p className="muted">Немає зв’язку з монітором з {time(updatedAt)}.</p>}
      {load.data && !missing && <Sheet data={load.data} at={load.at!} />}
    </section>
  );
}
