import { useEffect, useRef, useState } from 'react';
import { ApiError, deleteAlertGroup, listAlertGroups, testAlertGroup, updateAlertGroup } from '../api';
import { lowerFirst, plural } from '../fmt';
import { IconWarning } from '../icons';
import { useStore } from '../store';
import type { AlertGroup, AlertGroups as Data } from '../types';
import type { Alerting } from '../useAlerting';
import { DeliveryStatus, NAMES, testText } from './Channels';
import GroupDialog, { CONNECTION_WARNING, groupInput, LEVELS, NO_SERVERS_WITH_TAGS } from './GroupDialog';
import LoadState from './Load';
import MessengerIcon from './MessengerIcon';
import Modal from './Modal';

const NO_MESSENGER = 'Щоб створити групу, спершу треба підключити месенджер. Зверніться до того, хто обслуговує монітор: потрібні значення у файлі .env.';

const servers = (n: number): string => plural(n, 'сервер', 'сервери', 'серверів');

export default function AlertGroups({ state }: { state: Alerting['groups'] }) {
  const { overview, offline, notify } = useStore();
  const { load, data, set } = state;
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ id: string; ok: boolean; text: string } | null>(null);
  const [editing, setEditing] = useState<{ group: AlertGroup | null } | null>(null);
  const opened = useRef(editing);
  opened.current = editing;
  const [removing, setRemoving] = useState<AlertGroup | null>(null);
  const [removeError, setRemoveError] = useState('');
  const [focusId, setFocusId] = useState('');
  const list = useRef<HTMLUListElement>(null);

  // Після закриття вікна фокус — на перевірному повідомленні нової групи.
  useEffect(() => {
    if (!focusId) return;
    list.current?.querySelector<HTMLElement>(`[data-test="${focusId}"]`)?.focus();
    setFocusId('');
  }, [focusId]);

  const run = (id: string, action: () => Promise<void>): void => {
    if (busy !== null || offline) return;
    setBusy(id);
    setNotice(null);
    action()
      .catch(() => setNotice({ id, ok: false, text: 'Не вдалося виконати дію. Спробуйте ще раз.' }))
      .finally(() => setBusy(null));
  };

  // Вікно могли закрити й відкрити інше, поки тривало збереження: чуже не чіпаємо.
  const saved = (mine: NonNullable<typeof editing>, next: Data) => {
    set(next);
    notify(mine.group ? 'Зміни збережено' : 'Групу створено');
    if (opened.current !== mine) return;
    if (!mine.group) {
      const before = new Set(data?.groups.map((g) => g.id));
      setFocusId(next.groups.find((g) => !before.has(g.id))?.id ?? '');
    }
    setEditing(null);
  };

  const remove = () => {
    const group = removing!;
    if (busy !== null || offline) return;
    setBusy(group.id);
    setRemoveError('');
    deleteAlertGroup(group.id)
      .then((next) => {
        set(next);
        setRemoving(null);
        notify('Групу видалено');
      })
      .catch((failure: unknown) => {
        if (failure instanceof ApiError && failure.status === 404) {
          setRemoving(null);
          load.reload();
        } else setRemoveError('Не вдалося видалити: монітор не відповідає.');
      })
      .finally(() => setBusy(null));
  };

  const about = (g: AlertGroup): string => {
    const where = g.messenger === 'telegram' ? `Telegram, чат ${g.address}` : `${NAMES[g.messenger]}, канал «${g.address}»`;
    const tags = g.tagIds?.map((id) => overview?.tags.find((t) => t.id === id)?.name ?? 'невідомий тег').join(', ');
    const which = g.tagIds ? `Сервери з тегами: ${tags}` : 'Усі сервери';
    return `${where} · ${LEVELS[g.level]} · ${which} (${servers(g.serverCount)})${g.connection ? '' : ' · без повідомлень про зв’язок'}`;
  };
  const inactive = offline || busy !== null;
  // Без месенджера групу нема куди скерувати: пояснюємо замість кнопки.
  const possible = !!data && (data.available.telegram || data.available.webhooks.length > 0);
  const add = (primary: boolean) => possible && (
    <button type="button" className={primary ? 'btn btn-primary' : 'btn'} aria-disabled={offline} onClick={() => { if (!offline) setEditing({ group: null }); }}>Додати групу</button>
  );

  return (
    <>
      <div className="settings-head">
        <h2>Групи колег</h2>
        {!!data?.groups.length && add(false)}
      </div>
      <p className="muted">Окремим людям лише те, що їх стосується.</p>
      <LoadState load={load} />
      {data && data.groups.length === 0 && (
        <div className="panel empty">
          <p>{possible
            ? 'Груп ще немає. Створіть групу, щоб колеги отримували сповіщення про свої сервери.'
            : NO_MESSENGER}</p>
          {add(true)}
        </div>
      )}
      {!!data?.groups.length && (
        <div className="panel flush">
          <ul className="channels groups" ref={list}>
            {data.groups.map((g) => {
              return (
                <li key={g.id} role="group" aria-label={g.name}>
                  <label className="choice channel-name">
                    <input
                      type="checkbox"
                      aria-label={`Увімкнути групу ${g.name}`}
                      checked={g.enabled}
                      aria-disabled={inactive}
                      onChange={(e) => {
                        const enabled = e.target.checked;
                        run(g.id, async () => {
                          try {
                            set(await updateAlertGroup(g.id, { ...groupInput(g), enabled, updatedAt: g.updatedAt }));
                          } catch (failure) {
                            if (!(failure instanceof ApiError && failure.message === 'changed')) throw failure;
                            setNotice({ id: g.id, ok: false, text: 'Групу щойно змінив хтось інший. Перевірте й спробуйте ще раз.' });
                            set(await listAlertGroups());
                            return;
                          }
                          notify(enabled ? 'Групу ввімкнено' : 'Групу вимкнено');
                        });
                      }}
                    />
                    <strong><MessengerIcon channel={g.messenger} />{g.name}</strong>
                  </label>
                  <div className="buttons">
                    {g.configured && (
                      <button type="button" className="btn" data-test={g.id} aria-label={`Надіслати перевірне: ${g.name}`} aria-disabled={inactive}
                        onClick={() => run(g.id, async () => {
                          const result = await testAlertGroup(g.id);
                          const text = !result.delivered && result.reason === 'rejected' && g.messenger === 'telegram'
                            ? 'Telegram не прийняв повідомлення. Додайте бота у чат і перевірте ідентифікатор.'
                            : testText(g.messenger, result);
                          setNotice({ id: g.id, ok: result.delivered, text });
                          set(await listAlertGroups());
                        })}>
                        Надіслати перевірне
                      </button>
                    )}
                    <button type="button" className="btn" aria-label={`Змінити: ${g.name}`} aria-disabled={offline} onClick={() => { if (!offline) setEditing({ group: g }); }}>Змінити</button>
                    <button type="button" className="btn" aria-label={`Видалити: ${g.name}`} aria-disabled={offline} onClick={() => { if (!offline) { setRemoveError(''); setRemoving(g); } }}>Видалити</button>
                  </div>
                  <p className="group-about muted">{about(g)}</p>
                  {!g.configured && (
                    <p className="channel-result error">
                      <IconWarning /> Не налаштована, повідомлення не надсилаються. {g.messenger === 'telegram'
                        ? 'Telegram не налаштований на сервері монітора.'
                        : `Каналу «${g.address}» немає серед готових (файл .env).`}
                    </p>
                  )}
                  {g.serverCount === 0 && (
                    <p className="channel-result warn">
                      <IconWarning /> {g.tagIds ? NO_SERVERS_WITH_TAGS : 'Зараз немає жодного сервера. Група нічого не отримає.'}
                    </p>
                  )}
                  {g.sharedChannel && <p className="channel-result muted">Цей чат уже є загальним каналом: повідомлення прийде один раз.</p>}
                  {!g.enabled && (
                    <p className="channel-result muted">Вимкнено: група нічого не отримує.{g.connection && ` Після вмикання: ${lowerFirst(CONNECTION_WARNING)}`}</p>
                  )}
                  {(g.lastFailure || (g.enabled && g.configured)) && (
                    <DeliveryStatus channel={g.messenger} lastSuccessAt={g.lastSuccessAt} lastFailure={g.lastFailure}
                      never="Після запуску монітора ще не надсилалося. Надішліть перевірне повідомлення." />
                  )}
                  {notice?.id === g.id && (
                    <p role={notice.ok ? 'status' : 'alert'} className={notice.ok ? 'channel-result action-result' : 'channel-result action-result error'}>{notice.text}</p>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {editing && data && (
        <GroupDialog group={editing.group} data={data} onSaved={(next) => saved(editing, next)} onStale={load.reload} onClose={() => setEditing(null)} />
      )}
      {removing && (
        <Modal title={`Видалити групу «${removing.name}»?`} onClose={() => setRemoving(null)}>
          <p>Колеги з цієї групи більше не отримуватимуть сповіщень. Сервери та загальні канали не зміняться.</p>
          {removeError && <p role="alert" className="error">{removeError}</p>}
          <div className="buttons">
            <button type="button" className="btn btn-danger" aria-disabled={inactive} onClick={remove}>Так, видалити</button>
            <button type="button" className="btn" data-autofocus onClick={() => setRemoving(null)}>Скасувати</button>
          </div>
        </Modal>
      )}
    </>
  );
}
