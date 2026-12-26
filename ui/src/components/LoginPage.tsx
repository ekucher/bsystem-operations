import { useState, type FormEvent } from 'react';
import { ApiError, login } from '../api';
import { IconRack } from '../icons';
import type { AuthUser } from '../types';
import type { Theme } from '../useTheme';
import ThemeToggle from './ThemeToggle';

interface LoginPageProps {
  onLoggedIn: (user: AuthUser) => void;
  theme: Theme;
  onToggleTheme: () => void;
  notice?: string | null;
}

export default function LoginPage({ onLoggedIn, theme, onToggleTheme, notice }: LoginPageProps) {
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !password) return setError('Введіть ім’я й пароль.');
    setError(null);
    setBusy(true);
    login(name, password)
      .then(onLoggedIn)
      .catch((err: unknown) => setError(err instanceof ApiError && err.status === 401 ? 'Невірне ім’я або пароль.' : 'Не вдалося увійти. Спробуйте пізніше.'))
      .finally(() => setBusy(false));
  };

  return (
    <main className="login" id="content">
      <form className="panel login-card" onSubmit={submit} noValidate>
        <div className="login-brand"><IconRack /> BRAVO Монітор</div>
        <h1>Вхід</h1>
        {notice && <p role="status">{notice}</p>}
        <label className="field">Ім’я<input autoComplete="username" value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label className="field">Пароль<input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        {error && <p className="error" role="alert">{error}</p>}
        <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Вхід…' : 'Увійти'}</button>
      </form>
      <ThemeToggle theme={theme} onToggle={onToggleTheme} />
    </main>
  );
}
