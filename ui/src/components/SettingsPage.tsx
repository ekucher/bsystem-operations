import { useLayoutEffect, useRef, useState } from 'react';
import { getFleetStatus } from '../api';
import { form } from '../fmt';
import { COLUMN_ICON } from '../icons';
import { useStore } from '../store';
import { useLoad } from '../useLoad';
import { DEFAULT_PALETTE, PALETTES, type Palette } from '../palettes';
import type { Theme } from '../useTheme';
import { ALWAYS_SHOWN, arrange, hiddenColumns, inState, type View } from '../view';
import AlertSettings from './AlertSettings';
import LoadState from './Load';
import Modal from './Modal';

const servers = (n: number) => `${n} ${form(n, 'сервер', 'сервери', 'серверів')}`;

function Select<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: [T, string][]; onChange: (value: T) => void }) {
  return (
    <label className="select">
      <span>{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value as T)}>
        {options.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
      </select>
    </label>
  );
}

function Columns({ save }: { save: (patch: Partial<View>) => void }) {
  const { view, overview } = useStore();
  const load = useLoad(getFleetStatus, 'status');
  const [moved, setMoved] = useState('');
  const pressed = useRef<HTMLButtonElement | null>(null);
  // Перестановка переносить рядок у DOM, а браузер при цьому знімає фокус.
  useLayoutEffect(() => {
    pressed.current?.focus();
    pressed.current = null;
  }, [view.statusOrder]);

  if (!load.data) {
    if (!load.error) return <p className="muted" role="status">Завантажуємо стовпці…</p>;
    return (
      <p className="picked" role="alert">
        <span>Не вдалося отримати список стовпців.</span>
        <button type="button" className="btn" onClick={load.reload}>Спробувати ще раз</button>
      </p>
    );
  }

  const known = new Set(overview?.servers.map((s) => s.id));
  const rows = load.data.servers.filter((row) => !overview || known.has(row.serverId));
  const columns = arrange(load.data.columns, view.statusOrder);
  const hidden = hiddenColumns(columns, view.statusHidden);
  const toggle = (key: string, show: boolean) => save({ statusHidden: show ? [...hidden].filter((k) => k !== key) : [...hidden, key] });
  const move = (from: number, step: number, button: HTMLButtonElement) => {
    const to = from + step;
    if (to < 0 || to >= columns.length) return;
    const order = columns.map((c) => c.key);
    [order[from], order[to]] = [order[to], order[from]];
    pressed.current = button;
    setMoved(`${columns[from].title}: місце ${to + 1} з ${columns.length}`);
    save({ statusOrder: order });
  };

  return (
    <>
      <LoadState load={load} />
      <ul className="settings-columns">
        {columns.map(({ key, title }, i) => {
          const Icon = COLUMN_ICON[key];
          const errors = inState(rows, key, 'error');
          const warnings = inState(rows, key, 'warning');
          const always = key === ALWAYS_SHOWN;
          return (
            <li key={key}>
              <label className="choice">
                <input type="checkbox" checked={!hidden.has(key)} disabled={always} aria-describedby={`now-${key}`} onChange={(e) => toggle(key, e.target.checked)} />
                {Icon && <Icon className="icon" />}
                <span>{title}</span>
              </label>
              <span className="settings-now" id={`now-${key}`}>
                {always && <span className="muted">показуємо завжди. </span>}
                {errors > 0 ? <span className="bad">Зараз тут збій: {servers(errors)}</span> : warnings > 0 && <span className="warn">Зараз тут попередження: {servers(warnings)}</span>}
              </span>
              <span className="settings-move">
                <button type="button" className="btn" aria-label={`Вище: ${title}`} aria-disabled={i === 0} onClick={(e) => move(i, -1, e.currentTarget)}>↑</button>
                <button type="button" className="btn" aria-label={`Нижче: ${title}`} aria-disabled={i === columns.length - 1} onClick={(e) => move(i, 1, e.currentTarget)}>↓</button>
              </span>
            </li>
          );
        })}
      </ul>
      <p className="visually-hidden" aria-live="polite">{moved}</p>
    </>
  );
}

type Props = {
  username: string;
  theme: Theme | null;
  onTheme: (theme: Theme | null) => boolean;
  // Що діє зараз, зокрема коли вибрано «як у системі».
  shown: Theme;
  palette: Palette;
  onPalette: (palette: Palette) => boolean;
};

function Palettes({ shown, palette, onPick }: { shown: Theme; palette: Palette; onPick: (palette: Palette) => void }) {
  return (
    <fieldset className="palettes">
      <legend>Кольорова тема</legend>
      <div>
        {PALETTES.map(([id, title]) => (
          <label key={id}>
            <span className="swatch" data-palette={id} data-theme={shown} aria-hidden="true">
              <i className="bar" />
              <i className="card"><i className="line" /><i className="btn-dot" /></i>
            </span>
            <span className="name"><input type="radio" name="palette" checked={palette === id} onChange={() => onPick(id)} />{title}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function ViewSettings({ username, theme, onTheme, shown, palette, onPalette }: Props) {
  const { view, setView, resetView, notify } = useStore();
  const [asking, setAsking] = useState(false);
  const told = (saved: boolean, text = 'Збережено') => notify(saved ? text : 'Браузер не зберіг налаштування');
  const save = (patch: Partial<View>) => told(setView(patch));
  const reset = () => {
    setAsking(false);
    const view = resetView();
    const colours = onPalette(DEFAULT_PALETTE);
    told(onTheme(null) && colours && view, 'Повернуто типові налаштування');
  };

  return (
    <>
      <p>Зміни діють одразу й зберігаються лише в цьому браузері, для входу <b>{username}</b>.</p>

      <div className="settings-grid view">
        <div>
          <div className="panel">
            <h2>Загальне</h2>
            <Select label="Перший екран — що відкривається після входу" value={view.startPage} onChange={(startPage) => save({ startPage })}
              options={[['overview', 'Огляд'], ['status', 'Стан серверів']]} />
            <Select label="Світлий чи темний вигляд" value={theme ?? 'system'} onChange={(v) => told(onTheme(v === 'system' ? null : v))}
              options={[['system', 'Як у системі'], ['light', 'Світлий'], ['dark', 'Темний']]} />
            <Palettes shown={shown} palette={palette} onPick={(next) => told(onPalette(next))} />
          </div>

          <div className="panel">
            <h2>Огляд</h2>
            <label className="choice">
              <input type="checkbox" checked={view.overviewGroups} aria-describedby="groups-hint" onChange={(e) => save({ overviewGroups: e.target.checked })} />
              Ділити «Потрібна дія» за видом проблеми
            </label>
            <p className="muted settings-hint" id="groups-hint">Якщо вимкнути, усі проблеми будуть одним списком.</p>
            <Select label="Сервери «Гаразд»" value={view.overviewOk} onChange={(overviewOk) => save({ overviewOk })}
              options={[['auto', 'Згортати, коли їх понад 12'], ['collapsed', 'Завжди згорнуті'], ['open', 'Завжди відкриті']]} />
            <label className="choice">
              <input type="checkbox" checked={view.overviewStats} onChange={(e) => save({ overviewStats: e.target.checked })} />
              Одразу показувати статистику за ночі
            </label>
            <Select label="Порядок серверів" value={view.overviewSort} onChange={(overviewSort) => save({ overviewSort })}
              options={[['urgency', 'Спершу термінові'], ['name', 'За назвою'], ['code', 'За кодом']]} />
          </div>
        </div>
        <div className="panel">
          <h2>Стан серверів</h2>
          <Select label="Порядок серверів" value={view.statusSort} onChange={(statusSort) => save({ statusSort })}
            options={[['state', 'Спершу збої'], ['name', 'За назвою']]} />
          <h3>Стовпці — які показувати й у якому порядку</h3>
          <Columns save={save} />
        </div>
      </div>

      <div><button type="button" className="btn" onClick={() => setAsking(true)}>Повернути типові</button></div>
      {asking && (
        <Modal title="Повернути типові налаштування?" onClose={() => setAsking(false)}>
          <p>Вигляд і кольори стануть такими, як на самому початку. Кольори спільні для всіх входів у цьому браузері.</p>
          <div className="buttons"><button type="button" className="btn btn-primary" onClick={reset}>Так, повернути</button></div>
        </Modal>
      )}
    </>
  );
}

const SECTIONS = [
  ['view', '#/settings', 'Вигляд', 'лише у вас, у цьому браузері'],
  ['alerts', '#/settings/alerts', 'Сповіщення', 'спільні для всіх'],
] as const;

export default function SettingsPage({ section, ...props }: Props & { section: 'view' | 'alerts' }) {
  const { admin } = useStore();
  return (
    <section className="settings">
      <h1>Налаштування</h1>
      {admin && (
        <nav className="server-tabs settings-tabs" aria-label="Розділи налаштувань">
          {SECTIONS.map(([key, href, title, hint]) => (
            <a key={key} href={href} aria-current={key === section ? 'page' : undefined}>
              <b>{title}</b>{' '}
              <span>{hint}</span>
            </a>
          ))}
        </nav>
      )}
      {section === 'view' ? <ViewSettings {...props} /> : admin ? <AlertSettings /> : (
        <>
          <p>Сповіщення налаштовує адміністратор.</p>
          <p className="buttons"><a href="#/alerts">Журнал доставки</a><a href="#/settings">Мій вигляд</a></p>
        </>
      )}
    </section>
  );
}
