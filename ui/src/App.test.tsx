import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { card, fleetNights, overview, server } from './testData';

const SERVER_ID = '11111111-1111-4111-8111-111111111111';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

interface MockState {
  loggedIn: boolean;
  settings?: object;
}

function installFetchMock(state: MockState): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';

      if (url === '/api/v1/auth/me') {
        return state.loggedIn ? jsonResponse({ username: 'admin', role: 'admin', settings: state.settings }) : jsonResponse({ error: 'unauthorized' }, 401);
      }
      if (url === '/api/v1/auth/login' && method === 'POST') {
        state.loggedIn = true;
        return jsonResponse({ username: 'admin', role: 'admin', settings: state.settings });
      }
      if (url === '/api/v1/auth/logout' && method === 'POST') {
        state.loggedIn = false;
        return new Response(null, { status: 204 });
      }
      if (url.startsWith('/api/v1/admin/notifications')) {
        return jsonResponse({ notifications: [], nextBefore: null });
      }
      if (url === '/api/v1/admin/servers') {
        return jsonResponse(overview([server()]));
      }
      if (url.startsWith('/api/v1/admin/fleet/nights')) {
        return jsonResponse(fleetNights([SERVER_ID]));
      }
      if (url === `/api/v1/admin/servers/${SERVER_ID}`) {
        return jsonResponse(card(server()));
      }
      throw new Error(`Unhandled fetch in test: ${method} ${url}`);
    }),
  );
}

describe('App', () => {
  let state: MockState;

  beforeEach(() => {
    state = { loggedIn: false };
    installFetchMock(state);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows the login page when there is no session', async () => {
    render(<App />);
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Вхід' })).toBeInTheDocument();
    });
    expect(screen.getByLabelText('Ім’я')).toBeInTheDocument();
  });

  it('logs in and shows the overview with the server from the mock API', async () => {
    const user = userEvent.setup();
    render(<App />);

    await waitFor(() => expect(screen.getByLabelText('Ім’я')).toBeInTheDocument());
    await user.type(screen.getByLabelText('Ім’я'), 'admin');
    await user.type(screen.getByLabelText('Пароль'), 'test-password');
    await user.click(screen.getByRole('button', { name: 'Увійти' }));

    await waitFor(() => {
      expect(screen.getByRole('link', { name: 'Лабораторія «Тест»' })).toBeInTheDocument();
    });
    expect(screen.getByText('admin (адміністратор)')).toBeInTheDocument();
    // На вузькому екрані лишається сама іконка: назва не залежить від тексту.
    expect(document.querySelector('.add-btn')).toHaveAttribute('aria-label', 'Додати сервер');
  });

  it('відкриває картку сервера, вкладки живуть в адресі, «Огляд» повертає', async () => {
    state.loggedIn = true;
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole('link', { name: 'Лабораторія «Тест»' }));
    const title = await screen.findByRole('heading', { level: 1, name: 'Лабораторія «Тест»' });
    await waitFor(() => expect(title).toHaveFocus());
    expect(screen.getByRole('tab', { name: 'Стан' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('tab', { name: 'Конфігурація' })).not.toBeInTheDocument();

    screen.getByRole('tab', { name: 'Стан' }).focus();
    await user.keyboard('{End}');
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Історія' })).toHaveAttribute('aria-selected', 'true'));
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Історія' })).toHaveFocus());
    expect(window.location.hash).toBe(`#/server/${SERVER_ID}/history`);

    await user.click(screen.getByRole('link', { name: 'Огляд' , current: false }));
    await screen.findByRole('link', { name: 'Лабораторія «Тест»' });
  });

  it('вікно повертає фокус на кнопку, що його відкрила', async () => {
    state.loggedIn = true;
    const user = userEvent.setup();
    window.location.hash = `#/server/${SERVER_ID}`;
    render(<App />);

    const edit = await screen.findByRole('button', { name: 'Змінити теги' });
    await user.click(edit);
    await user.click(screen.getByRole('button', { name: 'Закрити' }));
    expect(edit).toHaveFocus();
  });

  it('logs out back to the login page', async () => {
    state.loggedIn = true;
    const user = userEvent.setup();
    render(<App />);

    await waitFor(() => screen.getByRole('link', { name: 'Лабораторія «Тест»' }));
    await user.click(screen.getByRole('button', { name: 'Вийти' }));

    await waitFor(() => {
      expect(screen.getByLabelText('Ім’я')).toBeInTheDocument();
    });
  });

  const signIn = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.type(await screen.findByLabelText('Ім’я'), 'admin');
    await user.type(screen.getByLabelText('Пароль'), 'test-password');
    await user.click(screen.getByRole('button', { name: 'Увійти' }));
  };
  const startOnStatus = () => { state.settings = { startPage: 'status' }; };

  it('перший екран з налаштувань — без «#», і знову після виходу та входу', async () => {
    startOnStatus();
    state.loggedIn = true;
    const user = userEvent.setup();
    render(<App />);
    expect(await screen.findByRole('heading', { level: 1, name: 'Стан серверів' })).toBeInTheDocument();
    expect(window.location.hash).toBe('#/status');
    await user.click(screen.getByRole('button', { name: 'Вийти' }));
    await screen.findByLabelText('Ім’я');
    expect(window.location.hash).toBe('');
    await signIn(user);
    expect(await screen.findByRole('heading', { level: 1, name: 'Стан серверів' })).toBeInTheDocument();
  });

  it('пряме посилання й «#/» переважають перший екран', async () => {
    startOnStatus();
    state.loggedIn = true;
    for (const hash of ['#/wall', `#/server/${SERVER_ID}`]) {
      window.location.hash = hash;
      const page = render(<App />);
      await waitFor(() => expect(screen.queryByLabelText('Ім’я')).not.toBeInTheDocument());
      await waitFor(() => expect(document.querySelector('.wall, .server-head')).toBeInTheDocument());
      expect(window.location.hash).toBe(hash);
      page.unmount();
    }
    window.location.hash = '#/';
    render(<App />);
    await screen.findByRole('link', { name: 'Лабораторія «Тест»' });
    expect(window.location.hash).toBe('#/');
    expect(screen.queryByRole('heading', { name: 'Стан серверів' })).not.toBeInTheDocument();
  });

  it('зіпсовані налаштування не заважають: відкривається огляд', async () => {
    localStorage.setItem('bsystem-ops-last', '{не json');
    state.settings = { startPage: 7, theme: 'x', palette: null, fontSize: [] };
    state.loggedIn = true;
    render(<App />);
    expect(await screen.findByRole('link', { name: 'Лабораторія «Тест»' })).toBeInTheDocument();
  });

  it('returns to the login page with a session-expired notice on a 401 during a background refresh (F3)', async () => {
    const user = userEvent.setup();
    let calls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/v1/auth/me') {
          return jsonResponse({ username: 'admin', role: 'admin' });
        }
        if (url.startsWith('/api/v1/admin/fleet/nights')) {
          return jsonResponse(fleetNights([SERVER_ID]));
        }
        if (url.startsWith('/api/v1/admin/notifications')) {
          return jsonResponse({ notifications: [], nextBefore: null });
        }
        calls += 1;
        return calls > 1 ? jsonResponse({ error: 'unauthorized' }, 401) : jsonResponse(overview([server()]));
      }),
    );

    render(<App />);
    await screen.findByRole('link', { name: 'Лабораторія «Тест»' });
    await user.click(screen.getByRole('button', { name: 'Оновити' }));

    await waitFor(() => expect(screen.getByLabelText('Ім’я')).toBeInTheDocument());
    expect(screen.getByText(/Сесія закінчилась/)).toBeInTheDocument();
  });
});
