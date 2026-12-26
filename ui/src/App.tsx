import { useEffect, useRef, useState, type ReactNode } from 'react';
import { logout, me, setSessionExpiredHandler } from './api';
import LoginPage from './components/LoginPage';
import NotificationsPage from './components/NotificationsPage';
import OverviewPage from './components/OverviewPage';
import ServerDetailPage from './components/ServerDetailPage';
import UserMenu from './components/UserMenu';
import { IconBell, IconOverview, IconRack } from './icons';
import { go, useRoute } from './router';
import type { HeartbeatConfig } from './staleness';
import type { AuthUser } from './types';
import { useTheme, type Theme } from './useTheme';

export default function App() {
  const [user, setUser] = useState<AuthUser | null | undefined>(undefined);
  const [notice, setNotice] = useState<string | null>(null);
  const { theme, toggleTheme } = useTheme();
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
  const onLogout = () => {
    logout()
      .catch(() => undefined)
      .finally(() => { setUser(null); go('#/'); });
  };
  return <Shell user={user} theme={theme} onToggleTheme={toggleTheme} onLogout={onLogout} />;
}

function Shell({ user, theme, onToggleTheme, onLogout }: { user: AuthUser; theme: Theme; onToggleTheme: () => void; onLogout: () => void }) {
  const route = useRoute();
  const admin = user.role === 'admin';
  const [heartbeatConfig, setHeartbeatConfig] = useState<HeartbeatConfig | null>(null);
  const routeKey = route.name === 'server' ? `server-${route.id}` : route.name;

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [routeKey]);

  const nav = (hash: string, label: string, icon: ReactNode, active: boolean) => (
    <a href={hash} aria-current={active ? 'page' : undefined}>{icon}{label}</a>
  );

  return (
    <>
      <button type="button" className="skip btn" onClick={() => document.getElementById('content')?.focus()}>Перейти до вмісту</button>
      <header className="top">
        <div className="top-inner">
          <a className="brand" href="#/" aria-label="BRAVO Монітор, на огляд"><IconRack /> <span>BRAVO<span className="brand-more"> Монітор</span></span></a>
          <nav aria-label="Розділи">
            {nav('#/', 'Огляд', <IconOverview />, route.name !== 'alerts')}
            {admin && nav('#/alerts', 'Сповіщення', <IconBell />, route.name === 'alerts')}
          </nav>
          <span className="top-space" />
          <UserMenu user={user} theme={theme} onToggleTheme={onToggleTheme} onLogout={onLogout} />
        </div>
      </header>
      <main className="page" id="content" tabIndex={-1}>
        {route.name === 'overview' && <OverviewPage user={user} onOpenServer={(id) => go(`#/server/${encodeURIComponent(id)}`)} onHeartbeatConfig={setHeartbeatConfig} />}
        {route.name === 'alerts' && admin && <NotificationsPage onBack={() => go('#/')} />}
        {route.name === 'server' && <ServerDetailPage key={route.id} user={user} serverId={route.id} onBack={() => go('#/')} heartbeatConfig={heartbeatConfig} />}
      </main>
    </>
  );
}
