import { useState, type ReactNode } from 'react';
import { IconTag } from '../icons';
import { useStore } from '../store';
import { isTagFilter, NO_TAGS } from '../tags';
import type { Tag } from '../types';

export function TagChip({ tag, children }: { tag: Tag; children?: ReactNode }) {
  return (
    <span className={`tag tag-c${tag.color}`}>
      <span className="tag-name">{tag.name}</span>
      {children}
    </span>
  );
}

// Теги в рядку огляду: до двох і «ще N». Натискання вмикає відбір.
// pointerOnly — у таблиці Tab не має ставати на кожному тегу: для клавіатури є меню «Теги».
export function RowTags({ tags, pointerOnly }: { tags: Tag[]; pointerOnly?: boolean }) {
  const { tagFilter, setTagFilter } = useStore();
  if (!tags.length) return null;
  const rest = tags.slice(2);
  return (
    <span className="row-tags">
      {tags.slice(0, 2).map((t) => (
        <button key={t.id} type="button" tabIndex={pointerOnly ? -1 : undefined} className={`tag tag-c${t.color}`} aria-label={`Відібрати за тегом ${t.name}`}
          onClick={() => setTagFilter({ ...tagFilter, ids: tagFilter.ids.includes(t.id) ? tagFilter.ids : [...tagFilter.ids, t.id] })}>
          <span className="tag-name">{t.name}</span>
        </button>
      ))}
      {rest.length > 0 && (
        <span className="muted" title={rest.map((t) => t.name).join(', ')}>ще {rest.length}<span className="visually-hidden">: {rest.map((t) => t.name).join(', ')}</span></span>
      )}
    </span>
  );
}

export function TagFilterMenu() {
  const { overview, tagFilter: f, setTagFilter } = useStore();
  const [q, setQ] = useState('');
  if (!overview) return null;
  const count = f.ids.length + (f.none ? 1 : 0);
  const list = overview.tags.filter((t) => t.name.toLocaleLowerCase('uk').includes(q.trim().toLocaleLowerCase('uk')));
  const toggle = (id: string) => setTagFilter({ ...f, ids: f.ids.includes(id) ? f.ids.filter((x) => x !== id) : [...f.ids, id] });
  return (
    <div className="select tag-filter">
      <span>Теги</span>
      <details className="menu" onKeyDown={(e) => { if (e.key === 'Escape') { e.currentTarget.open = false; e.currentTarget.querySelector('summary')!.focus(); } }}>
        <summary className="btn"><IconTag />{count ? `Вибрано: ${count}` : 'усі'}</summary>
        <div className="menu-list tag-menu">
          <input type="search" aria-label="Пошук тегу" placeholder="Пошук тегу" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="tag-options">
            {list.map((t) => (
              <label key={t.id} className="choice">
                <input type="checkbox" checked={f.ids.includes(t.id)} onChange={() => toggle(t.id)} />
                <TagChip tag={t} />
              </label>
            ))}
            {list.length === 0 && <p className="muted">Такого тегу немає.</p>}
            <label className="choice">
              <input type="checkbox" checked={f.none} onChange={() => setTagFilter({ ...f, none: !f.none })} />
              без тегів
            </label>
          </div>
          <fieldset>
            <legend>Показувати заклади, що мають</legend>
            {([['any', 'будь-який із вибраних'], ['all', 'усі вибрані']] as const).map(([mode, label]) => (
              <label key={mode} className="choice">
                <input type="radio" name="tag-mode" checked={f.mode === mode} onChange={() => setTagFilter({ ...f, mode })} />
                {label}
              </label>
            ))}
          </fieldset>
        </div>
      </details>
    </div>
  );
}

// Увімкнений відбір над списком і те, що лишилось поза ним.
export function TagSelection({ outside, plain }: { outside: number; plain?: boolean }) {
  const { overview, tagFilter: f, setTagFilter } = useStore();
  if (!overview || !isTagFilter(f)) return null;
  const chosen = f.ids.map((id) => overview.tags.find((t) => t.id === id)).flatMap((t) => t ?? []);
  return (
    <div className="selection" role="status">
      <p className="selection-tags">
        <span>Відбір{f.ids.length > 1 && (f.mode === 'all' ? ' (усі вибрані)' : ' (будь-який)')}:</span>
        {chosen.map((t) => (
          <TagChip key={t.id} tag={t}>
            {!plain && <button type="button" aria-label={`Прибрати тег ${t.name} з відбору`} onClick={() => setTagFilter({ ...f, ids: f.ids.filter((x) => x !== t.id) })}>×</button>}
          </TagChip>
        ))}
        {f.none && (
          <span className="tag tag-c5"><span className="tag-name">без тегів</span>{!plain && <button type="button" aria-label="Прибрати «без тегів» з відбору" onClick={() => setTagFilter({ ...f, none: false })}>×</button>}</span>
        )}
        {!plain && <button type="button" className="link" onClick={() => setTagFilter(NO_TAGS)}>Скинути</button>}
      </p>
      {outside > 0 && (
        <p className="outside">
          Поза відбором ще {outside} {outside % 10 === 1 && outside % 100 !== 11 ? 'сервер потребує' : outside % 10 >= 2 && outside % 10 <= 4 && (outside % 100 < 12 || outside % 100 > 14) ? 'сервери потребують' : 'серверів потребують'} дії.
          {!plain && <button type="button" className="link" onClick={() => setTagFilter(NO_TAGS)}>Показати всі</button>}
        </p>
      )}
    </div>
  );
}

