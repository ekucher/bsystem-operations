import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { fleetNights, overview, server } from './testData';

const SERVER_ID = '11111111-1111-4111-8111-111111111111';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

interface MockState {
  loggedIn: boolean;
}

function installFetchMock(state: MockState): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';

      if (url === '/api/v1/auth/me') {
        return state.loggedIn ? jsonResponse({ username: 'admin', role: 'admin' }) : jsonResponse({ error: 'unauthorized' }, 401);
      }
      if (url === '/api/v1/auth/login' && method === 'POST') {
        state.loggedIn = true;
        return jsonResponse({ username: 'admin', role: 'admin' });
      }
      if (url === '/api/v1/auth/logout' && method === 'POST') {
        state.loggedIn = false;
        return new Response(null, { status: 204 });
      }
      if (url === '/api/v1/admin/servers') {
        return jsonResponse(overview([server()]));
      }
      if (url.startsWith('/api/v1/admin/fleet/nights')) {
        return jsonResponse(fleetNights([SERVER_ID]));
      }
      if (url === `/api/v1/admin/servers/${SERVER_ID}`) {
        return jsonResponse({
          server: {
            id: SERVER_ID,
            institution_code: '01234567',
            product_type: 'LIMS',
            hostname: 'HOUSE-LIMS-01',
            status: 'approved',
            bravo_version: '5.3.0',
            created_at: '2026-09-01T00:00:00.000Z',
            approved_at: new Date().toISOString(),
            last_seen_at: '2026-09-23T00:00:00.000Z',
            last_heartbeat_at: '2026-09-23T00:00:00.000Z',
            isOnline: true,
            latestByCategory: {},
          },
          latestByCategory: {
            backup: { severity: 'SUCCESS', createdAt: '2026-09-23T00:00:00.000Z', payload: { message: 'архів OK' } },
          },
          events: [
            {
              id: 1,
              server_id: SERVER_ID,
              category: 'backup',
              severity: 'SUCCESS',
              payload: JSON.stringify({ message: 'архів OK' }),
              created_at: '2026-09-23T00:00:00.000Z',
            },
          ],
        });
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
  });

  it('navigates to the server detail page and back', async () => {
    state.loggedIn = true;
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole('link', { name: 'Лабораторія «Тест»' }));

    await waitFor(() => {
      // "архів OK" з'являється і в картці "Поточний стан", і в "Історії
      // подій" (той самий останній backup-event) — звужуємо пошук до
      // списку подій, щоб уникнути колізії з двома збігами.
      expect(within(screen.getByRole('list')).getByText('архів OK')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: 'Назад до списку' }));
    await screen.findByRole('link', { name: 'Лабораторія «Тест»' });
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

  it('renders event history without throwing when a stages payload is malformed (F1a)', async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url === '/api/v1/auth/me') {
          return jsonResponse({ username: 'admin', role: 'admin' });
        }
        if (url === '/api/v1/admin/servers') {
          return jsonResponse(overview([server()]));
        }
        if (url.startsWith('/api/v1/admin/fleet/nights')) {
          return jsonResponse(fleetNights([SERVER_ID]));
        }
        if (url === `/api/v1/admin/servers/${SERVER_ID}`) {
          return jsonResponse({
            server: {
              id: SERVER_ID,
              institution_code: '01234567',
              product_type: 'LIMS',
              hostname: 'HOUSE-LIMS-01',
              status: 'approved',
              bravo_version: '5.3.0',
              created_at: '2026-09-01T00:00:00.000Z',
              approved_at: '2026-09-01T00:00:00.000Z',
              last_seen_at: '2026-09-23T00:00:00.000Z',
              last_heartbeat_at: '2026-09-23T00:00:00.000Z',
              isOnline: true,
              latestByCategory: {},
            },
            latestByCategory: {},
            events: [
              {
                id: 1,
                server_id: SERVER_ID,
                category: 'backup',
                severity: 'WARNING',
                payload: JSON.stringify({ message: 'подія з рядком замість масиву', details: { stages: 'not-an-array' } }),
                created_at: '2026-09-23T00:00:00.000Z',
              },
              {
                id: 3,
                server_id: SERVER_ID,
                category: 'restore',
                stream: 'other',
                severity: 'WARNING',
                payload: JSON.stringify({ message: 'Подія невідомого типу', summary: 5, component: { name: 'Restore' }, details: ['x'] }),
                created_at: '2026-09-23T00:02:00.000Z',
              },
              {
                id: 2,
                server_id: SERVER_ID,
                category: 'maintenance',
                severity: 'ERROR',
                payload: JSON.stringify({
                  message: 'подія з частково зіпсованими етапами',
                  details: {
                    stages: [{ name: 'ok-stage', status: 'OK' }, { status: 'ERROR' }, 'not-an-object', 42],
                    truncated: true,
                  },
                }),
                created_at: '2026-09-23T00:01:00.000Z',
              },
            ],
          });
        }
        throw new Error(`Unhandled fetch in test: ${url}`);
      }),
    );

    render(<App />);
    await user.click(await screen.findByRole('link', { name: 'Лабораторія «Тест»' }));

    // Both malformed events render without throwing.
    await waitFor(() => screen.getByText('подія з рядком замість масиву'));
    expect(screen.getByText('подія з частково зіпсованими етапами')).toBeInTheDocument();

    expect(screen.getByText('Нерозпізнана подія (restore)')).toBeInTheDocument();

    // Expanding the second event shows the one valid stage and a note that
    // the rest were skipped, instead of crashing.
    await user.click(screen.getByText('подія з частково зіпсованими етапами'));
    await waitFor(() => screen.getByText('ok-stage'));
    expect(screen.getByText(/не вдалося розпізнати/)).toBeInTheDocument();
    expect(screen.getByText('Подробиці вкорочено.')).toBeInTheDocument();
    expect(screen.queryByText(/"truncated"/)).not.toBeInTheDocument();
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
