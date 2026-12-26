import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ApiError, createAlertGroup, updateAlertGroup } from '../api';
import { plural } from '../fmt';
import { useStore } from '../store';
import type { AlertGroup, AlertGroupInput, AlertGroups, AlertLevel } from '../types';
import { NAMES } from './Channels';
import MessengerIcon from './MessengerIcon';
import Modal from './Modal';
import { TagChip } from './Tags';

export const LEVELS: Record<AlertLevel, string> = { errors: 'Лише збої', warnings: 'Збої й попередження', all: 'Усе, зокрема успішні копії' };
export const CONNECTION_WARNING = 'Група одразу отримає повідомлення про сервери, які вже зараз не на зв’язку.';
export const NO_SERVERS_WITH_TAGS = 'Зараз із цими тегами немає жодного сервера. Група нічого не отримає, доки теги не з’являться.';

export const groupInput = ({ name, enabled, messenger, address, level, connection, tagIds }: AlertGroup): AlertGroupInput =>
  ({ name, enabled, messenger, address, level, connection, tagIds });

type Field = 'name' | 'address' | 'tags' | 'form';
type Errors = Partial<Record<Field, string>>;

export default function GroupDialog({ group, data, onSaved, onStale, onClose }: { group: AlertGroup | null; data: AlertGroups; onSaved: (next: AlertGroups) => void; onStale: () => void; onClose: () => void }) {
  const { overview, offline, refresh } = useStore();
  const [initial] = useState(() => ({
    name: group?.name ?? '',
    kind: group && group.messenger !== 'telegram' ? 'webhook' : 'telegram',
    chat: group?.messenger === 'telegram' ? group.address : '',
    hook: group && group.messenger !== 'telegram' ? `${group.messenger}:${group.address}` : '',
    level: group?.level ?? ('errors' as AlertLevel),
    connection: group?.connection ?? true,
    all: !group?.tagIds,
    tagIds: group?.tagIds ?? [],
  }));
  const [v, setValues] = useState(initial);
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const id = useId();
  const change = (patch: Partial<typeof initial>) => setValues((old) => ({ ...old, ...patch }));

  useEffect(() => {
    form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [errors]);

  const tags = overview?.tags ?? [];
  // Тег, видалений після відкриття вікна, не надсилаємо.
  const chosen = overview ? v.tagIds.filter((t) => tags.some((tag) => tag.id === t)) : v.tagIds;
  const count = overview?.servers.filter((s) => s.status === 'approved' && (v.all || s.tags.some((t) => chosen.includes(t.id)))).length;
  const hooks = data.available.webhooks.map((w) => ({ value: `${w.messenger}:${w.name}`, label: `${w.name} (${NAMES[w.messenger]})` }));
  // Канал групи, який прибрали з .env, лишається видимим у списку.
  if (initial.hook && !hooks.some((h) => h.value === initial.hook)) hooks.push({ value: initial.hook, label: `${group!.address} (немає у файлі .env)` });
  const nothing = !data.available.telegram && data.available.webhooks.length === 0;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const name = v.name.trim();
    const split = v.hook.indexOf(':');
    const messenger = v.kind === 'telegram' ? 'telegram' : (v.hook.slice(0, split) as AlertGroupInput['messenger']);
    const address = v.kind === 'telegram' ? v.chat.trim() : v.hook.slice(split + 1);
    const found: Errors = {};
    if (!name) found.name = 'Введіть назву групи.';
    if (v.kind === 'telegram') {
      if (!address) found.address = 'Введіть ідентифікатор чату.';
      else if (!/^-[1-9]\d{0,18}$/.test(address)) found.address = 'Це не схоже на ідентифікатор. Потрібне число, наприклад -1001234567890.';
    } else if (!v.hook) found.address = hooks.length ? 'Виберіть готовий канал.' : 'Готових каналів немає.';
    if (!v.all && chosen.length === 0) found.tags = 'Виберіть хоча б один тег.';
    else if (!v.all && chosen.length > 50) found.tags = 'Виберіть не більше 50 тегів.';
    if (offline) found.form = 'Не вдалося зберегти: монітор не відповідає.';
    setErrors(found);
    if (Object.keys(found).length) return;

    const input: AlertGroupInput = { name, enabled: group?.enabled ?? true, messenger, address, level: v.level, connection: v.connection, tagIds: v.all ? null : chosen };
    setBusy(true);
    // group — знімок на момент відкриття вікна, а не з останнього опитування.
    (group ? updateAlertGroup(group.id, { ...input, updatedAt: group.updatedAt }) : createAlertGroup(input))
      .then(onSaved)
      .catch((failure: unknown) => {
        setBusy(false);
        const code = failure instanceof ApiError ? failure.message : '';
        if (code === 'changed') {
          setErrors({ form: 'Цю групу щойно змінив хтось інший. Закрийте вікно й відкрийте його ще раз, щоб побачити нові значення.' });
          onStale();
        } else if (code === 'name_taken') setErrors({ name: 'Група з такою назвою вже є.' });
        else if (code === 'address_taken') {
          const other = data.groups.find((g) => g.id !== group?.id && g.messenger === messenger && g.address === address);
          const what = v.kind === 'telegram' ? 'Цей чат' : 'Цей канал';
          setErrors({ address: other ? `${what} уже є в групі «${other.name}». Змініть ту групу.` : `${what} уже є в іншій групі.` });
        } else if (code === 'not_configured') {
          setErrors({ address: v.kind === 'telegram' ? 'Telegram не налаштований на сервері монітора.' : 'Цього каналу вже немає серед готових (файл .env).' });
        } else if (code === 'unknown_tag') {
          setErrors({ tags: 'Одного з вибраних тегів уже немає. Перевірте вибір і збережіть ще раз.' });
          void refresh();
        } else if (code === 'group_limit') setErrors({ form: 'Груп уже 20, більше створити не можна. Видаліть непотрібну.' });
        else if (code === 'not_found') setErrors({ form: 'Цієї групи вже немає. Закрийте вікно.' });
        else if (code === 'invalid_request') setErrors({ form: 'Монітор не прийняв дані. Перевірте поля.' });
        else setErrors({ form: 'Не вдалося зберегти: монітор не відповідає.' });
      });
  };

  const invalid = (field: Field) => (errors[field] ? { 'aria-invalid': true, 'aria-describedby': `${id}-${field}` } : {});
  const error = (field: Field) => errors[field] && <p className="error" role="alert" id={`${id}-${field}`}>{errors[field]}</p>;
  const radio = <T extends string>(name: string, value: T, current: T, label: ReactNode, pick: () => void) => (
    <label className="choice">
      <input type="radio" name={`${id}-${name}`} value={value} checked={current === value} onChange={pick} />
      {label}
    </label>
  );
  const warns = v.connection && (!group || (group.enabled && !group.connection));

  return (
    <Modal title={group ? 'Зміна групи' : 'Нова група'} onClose={onClose} keepOnBackdrop={JSON.stringify(v) !== JSON.stringify(initial)}>
      <form className="group-form" ref={form} onSubmit={submit} noValidate>
        <label className="field">
          Назва групи
          <input value={v.name} maxLength={60} data-autofocus placeholder="Наприклад: Чергові адміністратори" {...invalid('name')} onChange={(e) => change({ name: e.target.value })} />
        </label>
        {error('name')}

        <fieldset>
          <legend>Куди надсилати</legend>
          {radio('kind', 'telegram', v.kind, <><MessengerIcon channel="telegram" />Telegram-чат</>, () => change({ kind: 'telegram' }))}
          {radio('kind', 'webhook', v.kind, <>Готовий канал{['discord', 'viber', 'slack', 'teams'].map((m) => <MessengerIcon key={m} channel={m} />)}</>, () => change({ kind: 'webhook' }))}
        </fieldset>
        {nothing && <p className="picked">Жоден месенджер не налаштований. Зверніться до того, хто обслуговує монітор: потрібні значення у файлі .env.</p>}
        {v.kind === 'telegram' ? (
          <>
            {!nothing && !data.available.telegram && <p className="picked">Telegram не налаштований на сервері монітора.</p>}
            <label className="field">
              Ідентифікатор чату
              <input value={v.chat} inputMode="text" autoComplete="off" {...invalid('address')} onChange={(e) => change({ chat: e.target.value })} />
            </label>
            {error('address')}
            <details className="setup-steps">
              <summary>Як підключити Telegram-чат</summary>
              <ol>
                <li>Додайте бота монітора в групу.</li>
                <li>Відкрийте цю групу на web.telegram.org/a.</li>
                <li>Скопіюйте з адреси все після # разом із мінусом.</li>
                <li>Вставте в це поле, збережіть і натисніть «Надіслати перевірне».</li>
              </ol>
            </details>
          </>
        ) : (
          <>
            {!nothing && hooks.length === 0 && <p className="picked">Готових каналів немає.</p>}
            <label className="field">
              Канал
              <select value={v.hook} {...invalid('address')} onChange={(e) => change({ hook: e.target.value })}>
                <option value="">виберіть канал</option>
                {hooks.map((h) => <option key={h.value} value={h.value}>{h.label}</option>)}
              </select>
            </label>
            {error('address')}
            <p className="muted">Готові канали додає той, хто обслуговує монітор (файл .env).</p>
          </>
        )}

        <fieldset>
          <legend>Про що повідомляти</legend>
          {(Object.keys(LEVELS) as AlertLevel[]).map((level) => <span key={level}>{radio('level', level, v.level, LEVELS[level], () => change({ level }))}</span>)}
        </fieldset>
        <label className="choice">
          <input type="checkbox" checked={v.connection} onChange={(e) => change({ connection: e.target.checked })} />
          Повідомляти, коли сервер зник зі зв’язку або знову з’явився
        </label>
        {warns && <p className="picked">{CONNECTION_WARNING}</p>}

        <fieldset>
          <legend>Про які сервери</legend>
          {radio('scope', 'all', v.all ? 'all' : 'tags', 'Усі сервери', () => change({ all: true }))}
          {radio('scope', 'tags', v.all ? 'all' : 'tags', 'Лише з тегами', () => change({ all: false }))}
        </fieldset>
        {!v.all && (
          <div role="group" aria-label="Теги групи">
            <div className="tag-options">
              {tags.map((t, i) => (
                <label key={t.id} className="choice">
                  <input type="checkbox" checked={v.tagIds.includes(t.id)} {...(i === 0 ? invalid('tags') : {})}
                    onChange={(e) => change({ tagIds: e.target.checked ? [...v.tagIds, t.id] : v.tagIds.filter((x) => x !== t.id) })} />
                  <TagChip tag={t} />
                </label>
              ))}
            </div>
            <p className="muted">{tags.length ? 'Досить одного з вибраних тегів.' : 'Тегів ще немає. Додайте тег на сторінці сервера.'}</p>
            {error('tags')}
          </div>
        )}
        <p aria-live="polite">
          {count !== undefined && (v.all || chosen.length > 0) && (count === 0 && !v.all ? NO_SERVERS_WITH_TAGS : `Зараз це ${plural(count, 'сервер', 'сервери', 'серверів')}.`)}
        </p>
        {error('form')}
        <div className="buttons">
          <button type="submit" className="btn btn-primary" aria-disabled={busy || offline}>{group ? 'Зберегти' : 'Створити групу'}</button>
          <button type="button" className="btn" onClick={onClose}>Скасувати</button>
        </div>
      </form>
    </Modal>
  );
}
