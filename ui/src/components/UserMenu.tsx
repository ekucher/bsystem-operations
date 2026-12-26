import { useEffect, useRef } from 'react';
import { IconBell, IconGear, IconList, IconLogout, IconMenu, IconMonitor, IconMoon, IconPlus, IconRefresh, IconStatus, IconSun, IconTag, IconUser } from '../icons';
import type { AuthUser } from '../types';
import type { Theme } from '../useTheme';
import ThemeToggle from './ThemeToggle';

export default function UserMenu({ user, theme, onToggleTheme, onLogout }: { user: AuthUser; theme: Theme; onToggleTheme: () => void; onLogout: () => void }) {
  const ref = useRef<HTMLDetailsElement>(null);
  const close = () => { if (ref.current) ref.current.open = false; };
  // Відкрите меню (тут і у відборі тегів) закривається натисканням поза ним.
  useEffect(() => {
    const outside = (e: Event) => {
      document.querySelectorAll<HTMLDetailsElement>('details.menu[open]').forEach((d) => { if (!d.contains(e.target as Node)) d.open = false; });
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, []);
  return (
    <>
      <span className="theme-slot"><ThemeToggle theme={theme} onToggle={onToggleTheme} /></span>
      <details className="menu user-menu" ref={ref} onKeyDown={(e) => { if (e.key === 'Escape') { close(); ref.current?.querySelector('summary')?.focus(); } }}>
        <summary className="top-btn" aria-label="Меню"><span className="user-name"><IconUser /> {user.username} ▾</span><span className="user-icon"><IconMenu /></span></summary>
        <div className="menu-list" onClick={close}>
          <span className="muted">{user.username} ({user.role === 'admin' ? 'адміністратор' : 'лише перегляд'})</span>
          <a className="only-phone" href="#/status"><IconStatus />Стан серверів</a>
          <a className="only-phone" href="#/events"><IconList />Події</a>
          <a className="only-phone" href="#/alerts"><IconBell />Сповіщення</a>
          {user.role === 'admin' && <a className="only-phone" href="#/add"><IconPlus />Додати сервер</a>}
          {user.role === 'admin' && <a href="#/tags"><IconTag />Керувати тегами</a>}
          <a href="#/upgrade"><IconRefresh />Оновлення версій</a>
          <a href="#/wall"><IconMonitor />Настінний екран</a>
          <a href="#/settings"><IconGear />Налаштування</a>
          <button type="button" className="only-phone" onClick={onToggleTheme}>{theme === 'dark' ? <IconSun /> : <IconMoon />}{theme === 'dark' ? 'Світла тема' : 'Темна тема'}</button>
          <button type="button" onClick={onLogout}><IconLogout />Вийти</button>
        </div>
      </details>
    </>
  );
}
