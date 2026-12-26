import { useId, useState, type KeyboardEvent } from 'react';
import { saveTags } from '../api';
import { nameOf } from '../fleet';
import { IconEdit, IconTag } from '../icons';
import { useStore } from '../store';
import { sameName, TAG_LIMIT, TAGS_PER_INSTITUTION } from '../tags';
import type { MonitorServer } from '../types';
import Modal from './Modal';
import { TagChip } from './Tags';

// Поле тегів: підказка наявних, Enter додає або створює, × прибирає.
function TagInput({ value, onChange }: { value: string[]; onChange: (names: string[]) => void }) {
  const { overview } = useStore();
  const [text, setText] = useState('');
  const [active, setActive] = useState(0);
  const id = useId();
  const all = overview?.tags ?? [];
  const query = text.trim();
  const full = value.length >= TAGS_PER_INSTITUTION;
  const free = all.filter((t) => !value.some((v) => sameName(v, t.name)) && t.name.toLocaleLowerCase('uk').includes(query.toLocaleLowerCase('uk')));
  const create = query && !all.some((t) => sameName(t.name, query)) && !value.some((v) => sameName(v, query));
  const options = [...free.map((t) => ({ name: t.name, label: t.name })), ...(create ? [{ name: query, label: `Створити тег «${query}»` }] : [])];
  const current = Math.min(active, Math.max(0, options.length - 1));
  const add = (name: string) => {
    if (full || value.some((v) => sameName(v, name))) return;
    onChange([...value, name.slice(0, TAG_LIMIT)]);
    setText('');
    setActive(0);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setActive(Math.max(0, Math.min(options.length - 1, current + (e.key === 'ArrowDown' ? 1 : -1))));
    }
    if (e.key === 'Enter' && query) {
      e.preventDefault();
      const exact = options.find((o) => sameName(o.name, query));
      const pick = active > 0 ? options[current] : exact ?? options[current];
      if (pick) add(pick.name);
      else setText('');
    }
  };
  return (
    <div className="tag-input">
      {value.length > 0 && (
        <p className="selection-tags">
          {value.map((name) => (
            <TagChip key={name} tag={all.find((t) => sameName(t.name, name)) ?? { id: name, name, color: 5 }}>
              <button type="button" aria-label={`Прибрати тег ${name}`} onClick={() => onChange(value.filter((v) => v !== name))}>×</button>
            </TagChip>
          ))}
        </p>
      )}
      <label className="field">
        Додати тег (до {TAG_LIMIT} знаків, не більше {TAGS_PER_INSTITUTION})
        <input data-autofocus role="combobox" aria-expanded={!full && options.length > 0} aria-controls={id} aria-autocomplete="list" aria-activedescendant={options.length ? `${id}-${current}` : undefined}
          maxLength={TAG_LIMIT} disabled={full} value={text} onChange={(e) => { setText(e.target.value); setActive(0); }} onKeyDown={onKey} />
      </label>
      {full ? <p className="muted">Досягнуто {TAGS_PER_INSTITUTION} тегів.</p> : (
        <ul className="suggest" role="listbox" id={id} aria-label="Наявні теги">
          {options.map((o, i) => (
            <li key={o.label} id={`${id}-${i}`} role="option" aria-selected={i === current} onClick={() => add(o.name)}>{o.label}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function TagsDialog({ server, onSaved, onClose }: { server: MonitorServer; onSaved?: () => void; onClose: () => void }) {
  const { offline, refresh, notify } = useStore();
  const [names, setNames] = useState(() => server.tags.map((t) => t.name));
  const [error, setError] = useState('');
  const save = async () => {
    try {
      await saveTags(server.institution_code, names);
      await refresh();
      onSaved?.();
      notify('Теги збережено');
      onClose();
    } catch {
      setError('Не вдалося зберегти: монітор не відповідає.');
    }
  };
  return (
    <Modal title="Теги закладу" onClose={onClose}>
      <p><strong>{nameOf(server)}</strong></p>
      <p className="muted">Тег отримають усі сервери закладу з кодом <strong>{server.institution_code}</strong>.</p>
      <TagInput value={names} onChange={setNames} />
      {error && <p role="alert" className="error">{error}</p>}
      <div className="buttons">
        <button type="button" className="btn btn-primary" disabled={offline} onClick={() => void save()}>Зберегти</button>
        <button type="button" className="btn" onClick={onClose}>Скасувати</button>
      </div>
    </Modal>
  );
}

export default function TagsCard({ server, onSaved }: { server: MonitorServer; onSaved: () => void }) {
  const { admin, offline } = useStore();
  const [open, setOpen] = useState(false);
  return (
    <section className="panel tags-card">
      <h2><IconTag /> Теги закладу</h2>
      {server.tags.length ? <p className="selection-tags">{server.tags.map((t) => <TagChip key={t.id} tag={t} />)}</p> : <p className="muted">Тегів немає.</p>}
      {admin && <button type="button" className="btn" disabled={offline} onClick={() => setOpen(true)}><IconEdit />Змінити теги</button>}
      {open && <TagsDialog server={server} onSaved={onSaved} onClose={() => setOpen(false)} />}
    </section>
  );
}
