import { useEffect, useState } from 'react';
import { activeAck, byUrgency, KINDS, mainProblem, matches, nameOf } from '../fleet';
import { form } from '../fmt';
import { IconCritical, IconEye, IconList, IconPlus, IconSkipped, IconSuccess } from '../icons';
import { periodLabel, periodQuery } from '../period';
import { matchesPick, pickLabel, type Pick } from '../progress';
import { go } from '../router';
import { useStore } from '../store';
import { isTagFilter, matchesTags, NO_TAGS } from '../tags';
import type { Group, MonitorServer } from '../types';
import { ROWS_QUERY } from '../useFleet';
import { newestVersion } from '../version';
import FleetProgress from './FleetProgress';
import { CauseCard, SilentCard, SinceYesterday } from './Insights';
import { Illustration } from './marks';
import MorningSummary from './MorningSummary';
import { Legend } from './NightMatrix';
import PeriodPicker from './PeriodPicker';
import ServerRow, { forgetOpened, lastOpened } from './ServerRow';
import { TagFilterMenu, TagSelection } from './Tags';

export interface Filters { tab: Group | 'all'; product: string; profile: string; version: string; maint: string; sort: string; pick: Pick | null; institution: string; code: string }
export const NO_FILTERS: Filters = { tab: 'all', product: 'all', profile: 'all', version: 'all', maint: 'all', sort: '', pick: null, institution: '', code: '' };

const ICONS = { action: IconCritical, review: IconEye, ok: IconSuccess, revoked: IconSkipped, all: IconList };
const TITLES: Record<Group, string> = { action: 'Потрібна дія', review: 'Переглянути', ok: 'Гаразд', revoked: 'Відкликані' };

const NOTES: Partial<Record<Group | 'all', string>> = { action: 'щось не працює', review: 'не терміново', ok: 'робити нічого не треба', all: 'показати весь список' };

interface Section { g: Group; key: string; title: string; note?: string; list: MonitorServer[] }

const maintenanceFailed = (s: MonitorServer): boolean => ['ERROR', 'CRITICAL'].includes(s.latestByCategory.maintenance?.severity ?? '');
const maintenanceStale = (s: MonitorServer): boolean => s.attention.some((a) => a.key === 'stale:maintenance');

export default function OverviewPage({ query, onQuery, filters, onFilters }: { query: string; onQuery: (q: string) => void; filters: Filters; onFilters: (f: Filters) => void }) {
  const { overview, nights, failed, offline, admin, tagFilter, setTagFilter, period, setPeriod, view } = useStore();
  // Порожнє — порядок із налаштувань.
  const sort = filters.sort || view.overviewSort;
  const [okOpen, setOkOpen] = useState(false);
  const [panel, setPanel] = useState(() => [filters.product, filters.profile, filters.version, filters.maint].some((v) => v !== 'all'));
  // Обраний період чи ніч діють лише в статистиці: її тоді видно одразу.
  const [stats, setStats] = useState(view.overviewStats || period.kind !== 'night' || !!filters.pick);
  const loaded = !!overview;

  // Повернення з картки: фокус на той самий рядок.
  useEffect(() => {
    if (!loaded || !lastOpened) return;
    const row = document.querySelector<HTMLElement>(`[data-row="${lastOpened}"]`);
    forgetOpened();
    row?.focus();
  }, [loaded]);

  if (!overview) return null;
  const { summary } = overview;
  if (overview.servers.length === 0) {
    return (
      <section className="empty">
        <Illustration size={200} />
        <h1>{offline ? 'За останніми даними серверів не було' : 'Підключіть перший сервер'}</h1>
        <p>Після підключення тут буде видно, чи є свіжа копія.</p>
        {admin ? <button type="button" className="btn btn-primary" onClick={() => go('#/add')}><IconPlus />Додати сервер</button> : <p className="muted">Сервер додає адміністратор.</p>}
      </section>
    );
  }

  const tagged = isTagFilter(tagFilter);
  const selected = overview.servers.filter((s) => matchesTags(s, tagFilter));
  const outside = overview.servers.filter((s) => !matchesTags(s, tagFilter) && s.group === 'action').length;
  const set = (patch: Partial<Filters>) => onFilters({ ...filters, ...patch });
  const own = nights[periodQuery(period)];
  const rows = nights[ROWS_QUERY];
  const latestVersion = newestVersion(summary.versions);
  // Відбір «натиснута ніч» читає знаки саме тієї ночі.
  const night = filters.pick?.kind === 'night' ? filters.pick.date : null;
  const pickData = night ? [own, rows].find((d) => d?.columns.some((c) => c.from === night)) : own;
  // Доки знаків ночі немає, «0 серверів» було б неправдою.
  const waiting = !!filters.pick && filters.pick.kind !== 'since' && !pickData;
  const shown = selected.filter((s) =>
    (!filters.pick || matchesPick(s, filters.pick, pickData)) &&
    matches(s, query) &&
    (filters.product === 'all' || s.product_type === filters.product) &&
    (filters.profile === 'all' || (s.server_profile === 'working-hours' ? 'working-hours' : 'always-on') === filters.profile) &&
    (filters.maint === 'all' || (filters.maint === 'error' ? maintenanceFailed(s) : maintenanceStale(s))) &&
    (filters.version === 'all' || (s.bravo_version !== null && s.bravo_version !== latestVersion)),
  );
  const order = (a: MonitorServer, b: MonitorServer) => sort === 'name'
    ? nameOf(a).localeCompare(nameOf(b), 'uk', { numeric: true })
    : sort === 'code' ? a.institution_code.localeCompare(b.institution_code) : byUrgency(a, b);
  // Спільна причина збирає рядки лише в звичайному перегляді, без пошуку й відбору.
  const causes = summary.silent ? [] : summary.commonCauses.filter((c) => shown.some((s) => c.serverIds.includes(s.id)));
  const grouping = causes.length > 0 && !query && !filters.pick && (filters.tab === 'all' || filters.tab === 'action');
  const grouped = new Set(grouping ? causes.flatMap((c) => c.groupedServerIds) : []);
  const inCards = shown.filter((s) => s.group === 'action' && grouped.has(s.id)).length;
  const groups = (['action', 'review', 'ok', 'revoked'] as const)
    .filter((g) => filters.tab === 'all' || filters.tab === g)
    .flatMap((g): Section[] => {
      const list = shown.filter((s) => s.group === g && !(g === 'action' && grouped.has(s.id))).sort(order);
      return g === 'action' && view.overviewGroups
        ? KINDS.map(({ key, title, note }) => ({ g, key: `${g}-${key}`, title, note, list: list.filter((s) => mainProblem(s).kind === key) }))
        : [{ g, key: g, title: TITLES[g], note: NOTES[g], list }];
    })
    .filter((x) => x.list.length > 0);
  const perInstitution = new Map<string, number>();
  for (const s of overview.servers) perInstitution.set(s.institution_code, (perInstitution.get(s.institution_code) ?? 0) + 1);
  const fresh = selected.filter((s) => s.group === 'action' && s.since === 'new').length;
  const inWork = selected.filter((s) => s.group === 'action' && activeAck(s)?.kind === 'work').length;
  const count = (g: Group) => (tagged ? selected.filter((s) => s.group === g).length : summary.groups[g]);
  const tabs = [
    ['action', 'Потрібна дія', count('action')],
    ['review', 'Переглянути', count('review')],
    ['ok', 'Гаразд', count('ok')],
    ['all', 'Усі', selected.length],
  ] as const;
  const news = [fresh > 0 && `нових з учора ${fresh}`, inWork > 0 && `у роботі ${inWork}`].filter(Boolean).join(' · ');
  const active = [filters.product, filters.profile, filters.version, filters.maint].filter((v) => v !== 'all').length + (tagged ? 1 : 0);
  const select = (label: string, key: 'product' | 'profile' | 'version' | 'maint' | 'sort', options: [string, string][]) => (
    <label className="select">
      <span>{label}</span>
      <select value={key === 'sort' ? sort : filters[key]} onChange={(e) => set({ [key]: e.target.value })}>
        {options.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
      </select>
    </label>
  );

  return (
    <>
      <MorningSummary servers={selected} selected={tagged} />
      <div className="tiles" role="group" aria-label="Групи серверів">
        {tabs.map(([key, label, n]) => {
          const TileIcon = ICONS[key];
          return (
            <button key={key} type="button" className={`tile tile-${key}${n ? '' : ' tile-zero'}`} aria-pressed={filters.tab === key} onClick={() => set({ tab: filters.tab === key ? 'all' : key })}>
              <TileIcon /><b className="num">{n}</b>
              <span className="tile-text"><strong>{label}</strong>{key === 'action' && news ? <span className="tile-news">{news}</span> : <span>{NOTES[key]}</span>}</span>
            </button>
          );
        })}
      </div>
      <div className="tools">
        <button type="button" className="btn" aria-expanded={panel} onClick={() => setPanel(!panel)}>{panel ? 'Сховати фільтри' : 'Фільтри'}{active > 0 && ` (${active})`}</button>
        <button type="button" className="btn" aria-expanded={stats} onClick={() => setStats(!stats)}>{stats ? 'Сховати статистику' : <>Показати статистику: {period.kind === 'night' ? 'поточна доба' : period.kind === 'days' ? `${period.n} діб` : 'свій період'}</>}</button>
      </div>
      {panel && (
        <div className="selects open tools-panel">
          <TagFilterMenu />
          {select('Продукт', 'product', [['all', 'усі'], ['LIMS', 'LIMS'], ['VETOFFICE', 'VetOffice']])}
          {select('Режим', 'profile', [['all', 'усі'], ['always-on', 'цілодобові'], ['working-hours', 'робочого часу']])}
          {select('Версія', 'version', [['all', 'усі'], ['old', 'лише стара']])}
          {select('Обслуговування', 'maint', [['all', 'усі'], ['error', 'збій'], ['stale', 'давно не було']])}
          {select('Сортування', 'sort', [['urgency', 'спершу термінові'], ['name', 'за назвою'], ['code', 'за кодом']])}
        </div>
      )}
      <TagSelection outside={outside} />
      {stats && (
        <section className="stats" aria-label="Статистика">
          <div className="period-bar">
            <SinceYesterday servers={selected} onPick={(pick) => set({ pick, tab: 'all' })} />
            {rows && (
              <PeriodPicker period={period} latest={rows.latest} from={own?.from ?? rows.latest} to={own?.to ?? rows.latest}
                onChange={(p) => { setPeriod(p); set({ pick: null }); }} />
            )}
          </div>
          <FleetProgress selected={tagged} servers={selected} onPick={(pick) => set({ pick, tab: 'all' })} />
          <Legend />
        </section>
      )}

      <SilentCard silent={summary.silent} />
      {grouping && causes.map((c) => <CauseCard key={`${c.title}:${c.serverIds[0]}`} cause={c} servers={shown} />)}
      {filters.pick && (
        <p className="picked" role="status">
          <span>{waiting ? (failed.has(periodQuery(period)) ? 'Не вдалося отримати дані за цю добу.' : 'Завантажуємо відбір…') : `Показано ${shown.length}: ${pickLabel(filters.pick, own ? periodLabel(period, own.from, own.to) : '')}`}</span>
          <button type="button" className="btn" onClick={() => set({ pick: null })}>Скинути</button>
        </p>
      )}

      {groups.length === 0 && inCards === 0 && !waiting && (
        <div className="empty">
          <p>{query ? `За запитом «${query}» серверів немає.` : 'У цій групі серверів немає.'}</p>
          <button type="button" className="btn" onClick={() => { onQuery(''); onFilters({ ...NO_FILTERS, institution: filters.institution, code: filters.code }); setTagFilter(NO_TAGS); }}>Скинути умови</button>
        </div>
      )}
      {inCards > 0 && <p className="muted">Ще {inCards} {form(inCards, 'сервер', 'сервери', 'серверів')} з групи «Потрібна дія» — у картці спільної причини вище.</p>}
      {groups.map(({ g, key, title, note, list }) => {
        const collapsible = g === 'ok' && filters.tab === 'all' && !query && !filters.pick && !tagged &&
          (view.overviewOk === 'collapsed' || (view.overviewOk === 'auto' && list.length > 12));
        const open = !collapsible || okOpen;
        const GroupIcon = g === 'action' ? null : ICONS[g];
        return (
          <section key={key} className={`group group-${g}`} aria-labelledby={`g-${key}`}>
            <h2 id={`g-${key}`}>
              {GroupIcon && <GroupIcon className={`icon group-icon-${g}`} />} {title} <span className="muted">{list.length}</span>
              {note && <span className="group-note">· {note}</span>}
            </h2>
            {collapsible && (
              <button type="button" className="btn" aria-expanded={open} onClick={() => setOkOpen(!open)}>
                {open ? 'Згорнути' : `Показати ${list.length} ${form(list.length, 'сервер', 'сервери', 'серверів')}`}
              </button>
            )}
            {open && (
              <ul className="rows">
                {list.map((s) => <ServerRow key={s.id} server={s} latest={latestVersion} named={perInstitution.get(s.institution_code)! > 1} />)}
              </ul>
            )}
          </section>
        );
      })}
    </>
  );
}
