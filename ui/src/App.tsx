import { useEffect, useRef, useState, type ReactNode } from 'react';
import { version } from '../package.json';
import { logout, me, setSessionExpiredHandler } from './api';
import LoginPage from './components/LoginPage';
import OrgPage from './components/OrgPage';
import AddServerPage from './components/AddServerPage';
import AlertsPage from './components/AlertsPage';
import EventsPage from './components/EventsPage';
import { MonitorLine } from './components/Insights';
import OverviewPage, { NO_FILTERS } from './components/OverviewPage';
import RecoveryPage from './components/RecoveryPage';
import ServerPage from './components/ServerPage';
import SettingsPage from './components/SettingsPage';
import StatusPage from './components/StatusPage';
import TagsPage from './components/TagsPage';
import TakeDialog from './components/TakeDialog';
import UpgradePage from './components/UpgradePage';
import UserMenu from './components/UserMenu';
import WallScreen from './components/WallScreen';
import { getNotifications } from './api';
import { time } from './fmt';
import { IconBell, IconGear, IconList, IconOverview, IconPlus, IconRack, IconSearch, IconStatus } from './icons';
import { NIGHT, readPeriod, writePeriod, type Period } from './period';
import { go, useRoute } from './router';
import { StoreContext, type Store } from './store';
import { isTagFilter, NO_TAGS, readTagFilter, writeTagFilter, type TagFilter } from './tags';
import type { AuthUser, MonitorServer } from './types';
import { useFleet } from './useFleet';
import type { Palette } from './palettes';
import { useTheme, type Theme } from './useTheme';
import { clearView, readView, saveView, viewKey, type View } from './view';

export default function App() {
  const [user, setUser] = useState<AuthUser | null | undefined>(undefined);
  const [notice, setNotice] = useState<string | null>(null);
  const { theme, choice, toggleTheme, setTheme, palette, setPalette } = useTheme();
  const signedIn = useRef(false);
  signedIn.current = !!user;

  useEffect(() => {
    me().then(setUser).catch(() => setUser(null));
  }, []);

  // 401 на будь-якому захищеному запиті означає, що сесії вже немає: на вхід.
  // Адреса лишається, тож після входу людина повертається туди ж.
  useEffect(() => {
    setSessionExpiredHandler(() => {
      if (signedIn.current) {
        setUser(null);
        setNotice('Сесія закінчилась, увійдіть знову.');
      }
    });
    return () => setSessionExpiredHandler(null);
  }, []);

  if (user === undefined) {
    return <main className="page"><div className="skeleton" role="status" aria-label="Завантаження"><i /><i /><i /></div></main>;
  }
  if (!user) {
    return <LoginPage onLoggedIn={(u) => { setNotice(null); setUser(u); }} theme={theme} onToggleTheme={toggleTheme} notice={notice} />;
  }
  // Невдалий вихід не видаємо за вихід: сесія на сервері лишається чинною.
  // Адресу очищено: після нового входу відкриється перший екран з налаштувань.
  const onLogout = () => logout().then(() => { window.history.replaceState(null, '', window.location.pathname + window.location.search); setUser(null); });
  return <Shell user={user} theme={theme} themeChoice={choice} onTheme={setTheme} palette={palette} onPalette={setPalette} onToggleTheme={toggleTheme} onLogout={onLogout} />;
}

// Відбір за тегами й період живуть в адресі огляду: посилання можна надіслати.
function useAddressState() {
  const [period, setPeriodState] = useState<Period>(() => readPeriod(window.location.hash) ?? NIGHT);
  const [tagFilter, setTagState] = useState<TagFilter>(() => readTagFilter(window.location.hash) ?? NO_TAGS);
  const current = useRef({ period, tagFilter });
  current.current = { period, tagFilter };
  // Огляд, події й екран на стіну ділять той самий відбір в адресі.
  const onOverview = () => /^(#\/?|#\/status|#\/events|#\/wall|#\/upgrade|#\/server\/[^/?]+\/services)?(\?.*)?$/.test(window.location.hash);
  const write = (next: string) => {
    if (next !== (window.location.hash || '#/')) window.history.replaceState(null, '', next);
  };
  const setPeriod = (p: Period) => {
    current.current.period = p;
    setPeriodState(p);
    if (onOverview()) write(writePeriod(window.location.hash, p));
  };
  const setTagFilter = (f: TagFilter) => {
    current.current.tagFilter = f;
    setTagState(f);
    if (onOverview()) write(writeTagFilter(window.location.hash, f));
  };
  useEffect(() => {
    const sync = () => {
      const url = { period: readPeriod(window.location.hash), tags: readTagFilter(window.location.hash) };
      if (url.period) setPeriodState(url.period);
      if (url.tags) setTagState(url.tags);
      if (!onOverview()) return;
      // Перехід на огляд без параметрів повертає вибране раніше в адресу.
      let next = window.location.hash || '#/';
      if (!url.period && current.current.period.kind !== 'night') next = writePeriod(next, current.current.period);
      if (!url.tags && isTagFilter(current.current.tagFilter)) next = writeTagFilter(next, current.current.tagFilter);
      write(next);
    };
    window.addEventListener('hashchange', sync);
    return () => window.removeEventListener('hashchange', sync);
  }, []);
  return { period, setPeriod, tagFilter, setTagFilter };
}

function Shell({ user, theme, themeChoice, onTheme, palette, onPalette, onToggleTheme, onLogout }: { user: AuthUser; theme: Theme; themeChoice: Theme | null; onTheme: (theme: Theme | null) => boolean; palette: Palette; onPalette: (palette: Palette) => boolean; onToggleTheme: () => void; onLogout: () => Promise<void> }) {
  // Перший екран — лише коли адресу відкрито без «#»; стоїть до useRoute, щоб не блимав огляд.
  const [view, setViewState] = useState(() => {
    const initial = readView(user.username);
    if (!window.location.hash && initial.startPage === 'status') window.history.replaceState(null, '', '#/status');
    return initial;
  });
  const route = useRoute();
  const admin = user.role === 'admin';
  const { period, setPeriod, tagFilter, setTagFilter } = useAddressState();
  const { overview, nights, failed, updatedAt, offline, refresh } = useFleet(period);
  const [query, setQuery] = useState('');
  const [filters, setFilters] = useState(NO_FILTERS);
  // Налаштування, змінене в іншій вкладці.
  useEffect(() => {
    const sync = (e: StorageEvent) => {
      if (e.key === viewKey(user.username) || e.key === null) setViewState(readView(user.username));
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [user.username]);
  // Новий порядок за замовчуванням знімає тимчасовий вибір на огляді.
  const applyView = (patch: Partial<View>) => {
    setViewState(readView(user.username));
    if ('overviewSort' in patch) setFilters((f) => ({ ...f, sort: '' }));
  };
  const setView = (patch: Partial<View>) => {
    const saved = saveView(user.username, patch);
    applyView(patch);
    return saved;
  };
  const resetView = () => {
    const saved = clearView(user.username);
    applyView({ overviewSort: 'urgency' });
    return saved;
  };
  const [searchOpen, setSearchOpen] = useState(false);
  const [taken, setTaken] = useState<MonitorServer[]>([]);
  const [toast, setToast] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const routeKey = route.name === 'server' ? `server-${route.id}` : route.name === 'settings' ? `settings-${route.section}` : route.name;

  useEffect(() => {
    window.scrollTo(0, 0);
    setTaken([]);
  }, [routeKey]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(''), 4000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  // Лічильник на вкладці: серед 50 останніх повідомлень.
  const [undelivered, setUndelivered] = useState(0);
  useEffect(() => {
    getNotifications('limit=50').then(
      ({ notifications }) => setUndelivered(notifications.filter((n) => n.status === 'failed' || n.status === 'partial').length),
      () => undefined,
    );
  }, [updatedAt]);

  // «/» — пошук.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (e.key !== '/' || /INPUT|TEXTAREA|SELECT/.test(target.tagName) || document.querySelector('dialog[open]')) return;
      e.preventDefault();
      setSearchOpen(true);
      requestAnimationFrame(() => search.current?.focus());
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const store: Store = {
    overview, nights, failed, updatedAt, offline, admin, refresh, tagFilter, setTagFilter, period, setPeriod,
    openTake: (...list) => setTaken(list),
    notify: setToast,
    view, setView, resetView,
  };
  const nav = (hash: string, label: string, icon: ReactNode, active: boolean, badge?: number) => (
    <a href={hash} aria-current={active ? 'page' : undefined}>
      {icon}
      {label}
      {!!badge && <span className="badge">{badge}<span className="visually-hidden"> не доставлено</span></span>}
    </a>
  );

  if (route.name === 'wall') {
    return (
      <StoreContext.Provider value={store}>
        <WallScreen version={version} />
      </StoreContext.Provider>
    );
  }

  return (
    <StoreContext.Provider value={store}>
      <button type="button" className="skip btn" onClick={() => document.getElementById('content')?.focus()}>Перейти до вмісту</button>
      <header className={searchOpen ? 'top searching' : 'top'}>
        <div className="top-inner">
          <a className="brand" href="#/" aria-label="BRAVO Монітор, на огляд"><IconRack /> <span>BRAVO<span className="brand-more"> Монітор</span></span></a>
          <nav aria-label="Розділи">
            {nav('#/', 'Огляд', <IconOverview />, route.name === 'overview' || route.name === 'server')}
            {nav('#/status', 'Стан серверів', <IconStatus />, route.name === 'status')}
            {nav('#/events', 'Події', <IconList />, route.name === 'events')}
            {nav('#/alerts', 'Сповіщення', <IconBell />, route.name === 'alerts', undelivered)}
            <a className="nav-settings" href="#/settings" aria-label="Налаштування" title="Налаштування" aria-current={route.name === 'settings' ? 'page' : undefined}><IconGear /><span>Налаштування</span></a>
          </nav>
          <div className="search">
            <IconSearch />
            <input ref={search} type="search" placeholder="Заклад, код, сервер  /" aria-label="Знайти сервер: заклад, код або назва" value={query}
              onChange={(e) => { setQuery(e.target.value); if (route.name !== 'overview' && route.name !== 'status') go('#/'); }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') { e.preventDefault(); setQuery(''); setSearchOpen(false); }
                if (e.key === 'Enter') document.querySelector<HTMLElement>('[data-row]')?.focus();
              }} />
          </div>
          <button type="button" className="top-btn search-toggle" aria-expanded={searchOpen} aria-label="Пошук" onClick={() => { setSearchOpen(!searchOpen); requestAnimationFrame(() => search.current?.focus()); }}><IconSearch /></button>
          {admin && <a className="top-btn add-btn" href="#/add" aria-label="Додати сервер" title="Додати сервер"><IconPlus /> <span>Додати сервер</span></a>}
          <UserMenu user={user} theme={theme} onToggleTheme={onToggleTheme} onLogout={() => void onLogout().catch(() => setToast('Вийти не вдалося: монітор не відповідає. Ви досі в системі.'))} />
        </div>
      </header>
      {offline && (
        <div className="banner" role="alert">
          <span><strong>{updatedAt ? `Дані на ${time(updatedAt)}.` : 'Даних ще не отримано.'}</strong> Монітор не відповідає, стан серверів міг змінитися. Дії вимкнено.</span>
          <button type="button" className="btn" onClick={() => void refresh()}>Спробувати ще раз</button>
        </div>
      )}
      <main className="page" id="content" tabIndex={-1}>
        {route.name === 'overview' && !overview && !offline && <div className="skeleton" role="status" aria-label="Завантаження"><i /><i /><i /><i /><i /></div>}
        {route.name === 'overview' && !overview && offline && <div className="empty"><h1>Дані не завантажено</h1><p>Монітор не відповідає.</p></div>}
        {route.name === 'overview' && <OverviewPage query={query} onQuery={setQuery} filters={filters} onFilters={setFilters} />}
        {route.name === 'status' && <StatusPage query={query} onQuery={setQuery} filters={filters} onFilters={setFilters} />}
        {route.name === 'events' && <EventsPage />}
        {route.name === 'alerts' && <AlertsPage />}
        {route.name === 'add' && <AddServerPage key={route.serverId ?? ''} serverId={route.serverId} />}
        {route.name === 'tags' && <TagsPage />}
        {route.name === 'settings' && <SettingsPage section={route.section} username={user.username} theme={themeChoice} onTheme={onTheme} shown={theme} palette={palette} onPalette={onPalette} />}
        {route.name === 'upgrade' && <UpgradePage />}
        {route.name === 'recovery' && <RecoveryPage key={route.id} id={route.id} />}
        {route.name === 'server' && <ServerPage key={route.id} id={route.id} tab={route.tab} />}
        {route.name === 'org' && <OrgPage key={route.code} code={route.code} />}
        <MonitorLine version={version} />
      </main>
      {taken.length > 0 && <TakeDialog servers={taken} onClose={() => setTaken([])} />}
      <div className="toast" role="status">{toast}</div>
    </StoreContext.Provider>
  );
}
