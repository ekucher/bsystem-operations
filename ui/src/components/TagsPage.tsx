import { useEffect, useState, type FormEvent } from 'react';
import { ApiError, deleteTag, listAlertGroups, mergeTag, updateTag } from '../api';
import { plural } from '../fmt';
import { IconTag } from '../icons';
import { useStore } from '../store';
import { TAG_LIMIT } from '../tags';
import type { Overview } from '../types';
import Modal from './Modal';
import { TagChip } from './Tags';

export const TAG_COLORS = ['синій', 'блакитний', 'індиговий', 'фіолетовий', 'сливовий', 'графітовий'];
type Tag = Overview['tags'][number];
type Confirm = { kind: 'delete'; tag: Tag } | { kind: 'merge'; tag: Tag; into: Tag };
const institutions = (n: number): string => plural(n, 'заклад', 'заклади', 'закладів');

function TagLine({ tag, ask, inUse }: { tag: Tag; ask: (c: Confirm) => void; inUse: string[] | null }) {
  const { overview, offline, refresh, notify } = useStore();
  const [name, setName] = useState(tag.name);
  const [into, setInto] = useState('');
  const [error, setError] = useState('');
  const others = overview!.tags.filter((t) => t.id !== tag.id);
  const save = async (change: { name?: string; color?: number }) => {
    setError('');
    try {
      await updateTag(tag.id, change);
      await refresh();
      notify('Тег збережено');
    } catch (failure) {
      if (failure instanceof ApiError && failure.message === 'tag_exists') {
        // Пропонуємо об'єднати з тегом, що вже має таку назву.
        const same = others.find((t) => t.name.toLocaleLowerCase('uk') === change.name?.toLocaleLowerCase('uk'));
        if (same) setInto(same.id);
        setError('Тег із такою назвою вже є: їх можна об’єднати.');
      } else {
        setError('Не вдалося зберегти: монітор не відповідає.');
      }
    }
  };
  const rename = (e: FormEvent) => { e.preventDefault(); if (name.trim()) void save({ name: name.trim() }); };
  return (
    <li>
      <div className="tag-line-head"><TagChip tag={tag} /><span className="muted">{institutions(tag.institutions)}</span></div>
      <form className="tag-line-form" onSubmit={rename}>
        <input aria-label={`Нова назва тегу ${tag.name}`} maxLength={TAG_LIMIT} value={name} onChange={(e) => setName(e.target.value)} />
        <button type="submit" className="btn" disabled={offline || !name.trim() || name.trim() === tag.name}>Перейменувати</button>
        <select aria-label={`Колір тегу ${tag.name}`} value={tag.color} disabled={offline} onChange={(e) => void save({ color: Number(e.target.value) })}>
          {TAG_COLORS.map((c, i) => <option key={c} value={i}>{c}</option>)}
        </select>
        <select aria-label={`Об’єднати тег ${tag.name} з`} value={into} disabled={offline} onChange={(e) => setInto(e.target.value)}>
          <option value="">об’єднати з…</option>
          {others.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
        <button type="button" className="btn" disabled={offline || !others.some((t) => t.id === into)} onClick={() => ask({ kind: 'merge', tag, into: others.find((t) => t.id === into)! })}>Об’єднати</button>
        <button type="button" className="btn btn-danger" disabled={offline} onClick={() => ask({ kind: 'delete', tag })}>Видалити</button>
      </form>
      {error && <p role="alert" className="error">{error}</p>}
      {inUse && (
        <p role="alert" className="error">
          Тег не видалено: за ним відбирають сервери {inUse.length === 1 ? 'для групи' : 'для груп'} {inUse.map((n) => `«${n}»`).join(', ')}.
          Спершу приберіть його там: <a href="#/settings/alerts">Налаштування сповіщень</a>.
        </p>
      )}
    </li>
  );
}

// Об’єднання тегів розширює відбір груп колег: про це кажемо до того, як підтвердять.
function MergeGroups({ ids, onChecked }: { ids: string[]; onChecked: () => void }) {
  const [names, setNames] = useState<string[] | null | 'failed'>(null);
  useEffect(() => {
    listAlertGroups()
      .then(({ groups }) => setNames(groups.filter((g) => g.tagIds?.some((t) => ids.includes(t))).map((g) => g.name)))
      .catch(() => setNames('failed'))
      .finally(onChecked);
  }, []);
  if (names === null) return <p className="muted" role="status">Перевіряємо групи колег…</p>;
  if (names === 'failed') return <p className="picked" role="alert">Не вдалося перевірити, чи є ці теги в групах колег.</p>;
  if (names.length === 0) return null;
  return (
    <p className="picked" role="status">
      <span>{names.length === 1 ? 'Група' : 'Групи'} {names.map((n) => `«${n}»`).join(', ')} {names.length === 1 ? 'почне' : 'почнуть'} отримувати сповіщення про заклади обох тегів.</span>
    </p>
  );
}

export default function TagsPage() {
  const { overview, admin, offline, refresh, notify } = useStore();
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [inUse, setInUse] = useState<{ id: string; groups: string[] } | null>(null);
  const [checked, setChecked] = useState(false);
  const ask = (c: Confirm) => { setChecked(false); setConfirm(c); };
  if (!overview) return null;
  if (!admin) return <div className="empty"><h1>Теги</h1><p>Тегами керує адміністратор.</p></div>;
  const run = async () => {
    const c = confirm!;
    setConfirm(null);
    setInUse(null);
    try {
      if (c.kind === 'delete') await deleteTag(c.tag.id);
      else await mergeTag(c.tag.id, c.into.id);
      notify(c.kind === 'delete' ? 'Тег видалено' : 'Теги об’єднано');
    } catch (failure) {
      if (failure instanceof ApiError && failure.message === 'tag_in_use') setInUse({ id: c.tag.id, groups: (failure.body as { groups?: string[] }).groups ?? [] });
      else notify('Не вдалося: монітор не відповідає.');
    }
    await refresh();
  };
  return (
    <section>
      <h1><IconTag /> Керувати тегами</h1>
      {overview.tags.length === 0 ? (
        <div className="empty"><p>Тегів ще немає. Додайте перший на сторінці сервера.</p></div>
      ) : (
        <ul className="panel flush tag-lines">
          {overview.tags.map((t) => <TagLine key={`${t.id}-${t.name}`} tag={t} ask={ask} inUse={inUse?.id === t.id ? inUse.groups : null} />)}
        </ul>
      )}
      {confirm && (
        <Modal title={confirm.kind === 'delete' ? 'Видалити тег?' : 'Об’єднати теги?'} onClose={() => setConfirm(null)}>
          <p>
            {confirm.kind === 'delete'
              ? `Тег «${confirm.tag.name}» (${institutions(confirm.tag.institutions)}) буде видалено. Заклади лишаться, тег із них зникне.`
              : `Тег «${confirm.tag.name}» (${institutions(confirm.tag.institutions)}) стане тегом «${confirm.into.name}». Скасувати це не можна.`}
          </p>
          {confirm.kind === 'merge' && <MergeGroups ids={[confirm.tag.id, confirm.into.id]} onChecked={() => setChecked(true)} />}
          <div className="buttons">
            <button type="button" className={confirm.kind === 'delete' ? 'btn btn-danger' : 'btn btn-primary'} disabled={offline || (confirm.kind === 'merge' && !checked)} onClick={() => void run()}>{confirm.kind === 'delete' ? 'Видалити' : 'Об’єднати'}</button>
            <button type="button" className="btn" data-autofocus onClick={() => setConfirm(null)}>Скасувати</button>
          </div>
        </Modal>
      )}
    </section>
  );
}
