import { memo, useMemo, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { getFleetStatus } from '../api';
import { matches, matchesInstitution, nameOf } from '../fleet';
import { age, namesTime, stamp } from '../fmt';
import { COLUMN_ICON, IconServer, IconTag } from '../icons';
import { useStore } from '../store';
import { matchesTags, NO_TAGS } from '../tags';
import type { FleetStatus, MonitorServer, ServerStatusRow, StatusCell, StatusState } from '../types';
import { useLoad } from '../useLoad';
import { arrange, hiddenColumns, inState } from '../view';
import { Advice, TechDetails } from './Advice';
import HeadIcon from './HeadIcon';
import LoadState from './Load';
import Modal from './Modal';
import type { Filters } from './OverviewPage';
import { RowTags, TagFilterMenu, TagSelection } from './Tags';
import { TagsDialog } from './TagsCard';

const STATE_TEXT: Record<StatusState, string> = { error: 'збій', warning: 'попередження', ok: 'гаразд', none: 'немає даних або вимкнено' };
const GLYPH: Record<StatusState, string> = { ok: 'M2.500 6.300l2.400 2.400 4.600-5', warning: 'M6 2.200v4.300M6 9.300v.1', error: 'M3 3l6 6M9 3l-6 6', none: '' };
const RANK: Record<StatusState, number> = { error: 0, warning: 1, none: 2, ok: 2 };

// Колір і знак: стан видно й без кольору.
const Dot = ({ state }: { state: StatusState }) => (
  <span className={`dot dot-${state}`} aria-hidden="true">{GLYPH[state] && <svg viewBox="0 0 12 12"><path d={GLYPH[state]} /></svg>}</span>
);

const OTHER = { key: 'other', title: 'Інше' };
type Column = Pick<FleetStatus['columns'][number], 'key' | 'title'>;
const cellOf = (row: ServerStatusRow, key: string): StatusCell | null | undefined => (key === OTHER.key ? row.other : row.cells[key]);

function Mark({ cell, column, row, first, onOpen }: { cell: StatusCell; column: Column; row: ServerStatusRow; first?: boolean; onOpen: (serverId: string, key: string) => void }) {
  return (
    <button type="button" className="dot-btn" data-dot tabIndex={first ? 0 : -1} aria-haspopup="dialog"
      aria-label={`${column.title}: ${STATE_TEXT[cell.state]}. ${cell.text}`}
      title={`${column.title}: ${cell.text}${cell.at && !namesTime(cell.text, cell.at) ? ` · ${stamp(cell.at)}` : ''}`}
      onClick={() => onOpen(row.serverId, column.key)}>
      <Dot state={cell.state} />
    </button>
  );
}

// Без назви заклад уже названо за кодом.
const Code = ({ server }: { server: MonitorServer }) => (server.institution_name ? <span className="num org-code status-code">{server.institution_code}</span> : null);

interface RowProps { server: MonitorServer; row: ServerStatusRow; columns: Column[]; several: boolean; onOpen: (serverId: string, key: string) => void; onTags?: (server: MonitorServer) => void }
const Row = memo(function Row({ server, row, columns, several, onOpen, onTags }: RowProps) {
  return (
    <tr>
      <th scope="row">
        <span className="status-name">
          <IconServer className="icon status-server" />
          <span className="status-who">
            <a href={`#/server/${server.id}`} data-row={server.id} title={`${nameOf(server)} · ${server.institution_code} · ${server.hostname}`}>{nameOf(server)}</a>
            <Code server={server} />
          </span>
          {several && <span className="muted">{server.hostname}</span>}
          {row.other && <Mark cell={row.other} column={OTHER} row={row} first onOpen={onOpen} />}
          <RowTags tags={server.tags} pointerOnly />
          {onTags && <button type="button" className="tag-edit" aria-haspopup="dialog" title="Додати або змінити теги" aria-label={`Теги: ${nameOf(server)}`} onClick={() => onTags(server)}><IconTag />+</button>}
        </span>
      </th>
      {columns.map((column, i) => <td key={column.key}><Mark cell={row.cells[column.key]} column={column} row={row} first={i === 0} onOpen={onOpen} /></td>)}
      <td className="num status-seen">{row.lastSeenAt ? stamp(row.lastSeenAt) : '—'}</td>
    </tr>
  );
});

function CellDialog({ server, cell, column, onClose }: { server: MonitorServer; cell: StatusCell; column: Column; onClose: () => void }) {
  return (
    <Modal title={column.title} onClose={onClose}>
      <p><strong>{nameOf(server)}</strong> <Code server={server} /> · <span className="muted">{server.hostname}</span></p>
      <p className="status-result"><Dot state={cell.state} /><strong>{cell.text}</strong></p>
      {cell.at && <p>Коли: <span className="num">{!namesTime(cell.text, cell.at) && `${stamp(cell.at)} · `}{age(cell.at)} тому</span></p>}
      {cell.meaning && <p><b>Що означає:</b> {cell.meaning}</p>}
      <Advice action={cell.action} />
      <TechDetails lines={cell.tech ? [cell.tech] : []} />
      <div className="buttons"><a className="btn" href={`#/server/${server.id}`}>Відкрити картку сервера</a></div>
    </Modal>
  );
}

// Стрілки ходять між іконками шапки й кружечками, зокрема тим, що біля назви:
// Tab зупиняється лише на ньому й на першому в рядку.
function onArrows(e: KeyboardEvent<HTMLTableElement>) {
  const step = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] }[e.key];
  const cell = (e.target as HTMLElement).closest('[data-dot]')?.closest<HTMLTableCellElement>('td, th');
  if (!step || !cell) return;
  e.preventDefault();
  const { rows } = e.currentTarget;
  let row = (cell.parentElement as HTMLTableRowElement).rowIndex + step[0];
  let column = cell.cellIndex + step[1];
  // Кружечок біля назви є не в кожному рядку: клітинку без нього минаємо.
  while (rows[row]?.cells[column]) {
    const next = rows[row].cells[column].querySelector<HTMLElement>('[data-dot]');
    if (next) {
      // Сам фокус лишає кружечок частково під закріпленою назвою.
      next.focus({ preventScroll: true });
      next.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
      return;
    }
    row += step[0];
    column += step[1];
  }
}

export default function StatusPage({ query, onQuery, filters, onFilters }: { query: string; onQuery: (q: string) => void; filters: Filters; onFilters: (f: Filters) => void }) {
  const { overview, admin, offline, tagFilter, setTagFilter, view } = useStore();
  const load = useLoad(getFleetStatus, 'status');
  // null — порядок із налаштувань.
  const [chosen, setByName] = useState<boolean | null>(null);
  const byName = chosen ?? view.statusSort === 'name';
  // «Показати» приховані стовпці з попередженнями — до виходу з екрана.
  const [reveal, setReveal] = useState(false);
  const [open, setOpen] = useState<{ serverId: string; key: string } | null>(null);
  const [tagging, setTagging] = useState<MonitorServer | null>(null);
  const [onOpen] = useState(() => (serverId: string, key: string) => setOpen({ serverId, key }));

  const servers = overview?.servers ?? [];
  const known = new Map(servers.map((s) => [s.id, s]));
  const total = new Map<string, number>();
  for (const s of servers) total.set(s.institution_code, (total.get(s.institution_code) ?? 0) + 1);
  const rows = (load.data?.servers ?? []).flatMap((row) => {
    const server = known.get(row.serverId);
    return server ? [{ row, server }] : [];
  });
  const shown = rows
    .filter(({ server: s }) => matchesTags(s, tagFilter) && matches(s, query) && matchesInstitution(s, filters.institution, filters.code) && (filters.product === 'all' || s.product_type === filters.product))
    .sort((a, b) => (byName ? 0 : RANK[a.row.state] - RANK[b.row.state]) || nameOf(a.server).localeCompare(nameOf(b.server), 'uk', { numeric: true }) || a.server.hostname.localeCompare(b.server.hostname));
  // Приховування не ховає збій: рахуємо за всіма серверами, а не за відбором.
  const all = arrange(load.data?.columns ?? [], view.statusOrder);
  const hidden = hiddenColumns(all, view.statusHidden);
  const everyRow = rows.map(({ row }) => row);
  const troubled = all.filter((c) => hidden.has(c.key)).map((c) => ({ ...c, errors: inState(everyRow, c.key, 'error'), warnings: inState(everyRow, c.key, 'warning') }));
  const failing = troubled.filter((c) => c.errors > 0);
  const warned = reveal ? [] : troubled.filter((c) => !c.errors && c.warnings > 0);
  const visible = all.filter((c) => !hidden.has(c.key) || troubled.some((t) => t.key === c.key && (t.errors > 0 || (reveal && t.warnings > 0))));
  // Row має memo: список стовпців змінюється лише разом зі своїм складом.
  const columns = useMemo(() => visible, [load.data?.columns, visible.map((c) => c.key).join('\n')]);
  const count = (state: StatusState) => shown.filter(({ row }) => row.state === state).length;
  const picked = open && rows.find(({ row }) => row.serverId === open.serverId);
  const cell = picked && cellOf(picked.row, open.key);
  const column = open && [...(load.data?.columns ?? []), OTHER].find(({ key }) => key === open.key);

  return (
    <section>
      <div className="status-head">
        <div>
          <h1>Стан серверів</h1>
          <ul className="status-legend" aria-label="Кількість серверів за станом">
            <li><Dot state="error" />Збій: <b>{count('error')}</b></li>
            <li><Dot state="warning" />Попередження: <b>{count('warning')}</b></li>
            <li><Dot state="ok" />Гаразд: <b>{count('ok')}</b></li>
            <li><Dot state="none" />Немає даних або вимкнено{count('none') > 0 && <>: <b>{count('none')}</b></>}</li>
            <li className="muted status-hint">Натисніть кружечок, щоб побачити, що сталося</li>
          </ul>
        </div>
        <div className="selects open">
          <label className="select">
            <span>Назва установи</span>
            <input type="search" value={filters.institution} onChange={(e) => onFilters({ ...filters, institution: e.target.value })} />
          </label>
          <label className="select">
            <span>Код</span>
            <input type="search" inputMode="numeric" value={filters.code} onChange={(e) => onFilters({ ...filters, code: e.target.value })} />
          </label>
          <TagFilterMenu />
          <label className="select">
            <span>Продукт</span>
            <select value={filters.product} onChange={(e) => onFilters({ ...filters, product: e.target.value })}>
              <option value="all">усі</option><option value="LIMS">LIMS</option><option value="VETOFFICE">VetOffice</option>
            </select>
          </label>
          <label className="select">
            <span>Сортування</span>
            <select value={byName ? 'name' : 'state'} onChange={(e) => setByName(e.target.value === 'name')}>
              <option value="state">спершу збої</option><option value="name">за назвою</option>
            </select>
          </label>
        </div>
      </div>
      <TagSelection outside={0} />
      <LoadState load={load} />
      {failing.length > 0 && (
        <p className="picked" role="status"><span>Прибрано в налаштуваннях, але зараз там збій: {failing.map((c) => `«${c.title}» (серверів: ${c.errors})`).join(', ')}. Показуємо, доки збій триває.</span></p>
      )}
      {warned.length > 0 && (
        <p className="picked" role="status">
          <span>У прихованих стовпцях є попередження: {warned.map((c) => `«${c.title}» (серверів: ${c.warnings})`).join(', ')}.</span>
          <button type="button" className="btn" onClick={() => setReveal(true)}>Показати</button>
        </p>
      )}
      {load.data && overview && (shown.length === 0 ? (
        <div className="empty">
          <p>{rows.length === 0 ? 'Серверів ще немає.' : 'За цими умовами серверів немає.'}</p>
          {rows.length > 0 && <button type="button" className="btn" onClick={() => { onQuery(''); onFilters({ ...filters, product: 'all', institution: '', code: '' }); setTagFilter(NO_TAGS); setByName(null); }}>Скинути умови</button>}
        </div>
      ) : (
        <div className="status-scroll">
          <table className="status-table" style={{ '--n': columns.length } as CSSProperties} onKeyDown={onArrows}>
            <caption className="visually-hidden">Останній результат кожного етапу. Між кружечками ходять стрілки, Enter відкриває пояснення.</caption>
            <thead>
              <tr><th scope="col">Сервер</th>{columns.map(({ key, title, hint }, i) => {
                const Icon = COLUMN_ICON[key];
                return <th key={key} scope="col">{Icon ? <HeadIcon Icon={Icon} title={title} hint={hint} tabIndex={i === 0 ? 0 : -1} /> : title}</th>;
              })}<th scope="col">Останній зв’язок</th></tr>
            </thead>
            <tbody>
              {shown.map(({ row, server }) => <Row key={row.serverId} row={row} server={server} columns={columns} several={total.get(server.institution_code)! > 1} onOpen={onOpen} onTags={admin && !offline ? setTagging : undefined} />)}
            </tbody>
          </table>
        </div>
      ))}
      {picked && cell && column && <CellDialog server={picked.server} cell={cell} column={column} onClose={() => setOpen(null)} />}
      {tagging && <TagsDialog server={tagging} onClose={() => setTagging(null)} />}
    </section>
  );
}
