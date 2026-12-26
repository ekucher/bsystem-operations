import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import { card, fleetNights, overview, server as monitored } from '../testData';
import type { ServerStatus, UserRole } from '../types';

const AT = '2026-01-02T00:00:00.000Z';

let posts: string[];
let status: ServerStatus;
let role: UserRole;
let byCode: boolean;
let reply: () => Response;

function json(body: unknown, code = 200): Response {
  return new Response(JSON.stringify(body), { status: code, headers: { 'Content-Type': 'application/json' } });
}

function server(): ReturnType<typeof monitored> {
  return {
    ...monitored(),
    id: 'a', institution_code: '00000000', product_type: 'LIMS', hostname: 'SRV-01', status, bravo_version: '5.3.0',
    created_at: AT, approved_at: AT, last_seen_at: AT, last_heartbeat_at: AT, last_backup_ok_at: AT, key_issue_until: null,
    isOnline: true, backupOverdue: false, services: null, latestByCategory: {}, registered_by_code: byCode,
  };
}

async function openServer(): Promise<void> {
  render(<App />);
  await userEvent.click(await screen.findByRole('link', { name: 'Лабораторія «Тест»' }));
  await screen.findByRole('heading', { level: 1, name: 'Лабораторія «Тест»' });
}

beforeEach(() => {
  posts = [];
  status = 'approved';
  role = 'admin';
  byCode = false;
  reply = () => json({ status });
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'POST') {
      posts.push(url);
      return reply();
    }
    if (url.endsWith('/auth/me')) {
      return json({ username: 'u', role });
    }
    if (url.includes('/admin/notifications')) {
      return json({ notifications: [], nextBefore: null });
    }
    if (url.includes('/fleet/nights')) {
      return json(fleetNights(['a']));
    }
    return url.endsWith('/servers')
      ? json(overview([server()]))
      : json(card(server()));
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe('дії адміністратора на сторінці сервера', () => {
  it('перевидача: без підтвердження нічого не надсилає, скасування повертає кнопки', async () => {
    await openServer();
    await userEvent.click(screen.getByRole('button', { name: 'Перевидати ключ…' }));
    expect(screen.getByText(/Поточний ключ перестане діяти одразу/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Скасувати' }));
    expect(posts).toEqual([]);

    await userEvent.click(screen.getByRole('button', { name: 'Перевидати ключ…' }));
    await userEvent.click(screen.getByRole('button', { name: 'Так, перевидати' }));
    await waitFor(() => expect(posts).toEqual(['/api/v1/admin/servers/a/reissue']));
  });

  it('відкликання: після нього лишається тільки перевидача', async () => {
    await openServer();
    await userEvent.click(screen.getByRole('button', { name: 'Відкликати…' }));
    expect(screen.getByText(/Резервні копії на сервері створюватимуться й надалі/)).toBeInTheDocument();
    status = 'revoked';
    await userEvent.click(screen.getByRole('button', { name: 'Так, відкликати' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Відкликати…' })).not.toBeInTheDocument());
    expect(posts).toEqual(['/api/v1/admin/servers/a/revoke']);
    expect(await screen.findByRole('button', { name: 'Перевидати ключ…' })).toBeInTheDocument();
  });

  it('відмову API пояснює словами', async () => {
    status = 'revoked';
    reply = () => json({ error: 'enrollment_claim_missing' }, 409);
    await openServer();
    await userEvent.click(screen.getByRole('button', { name: 'Перевидати ключ…' }));
    await userEvent.click(screen.getByRole('button', { name: 'Так, перевидати' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Підключіть його заново');
  });

  it('сервер, підключений за кодом: радить видати новий код', async () => {
    reply = () => json({ error: 'use_enrollment_code', status: 'approved' }, 409);
    await openServer();
    await userEvent.click(screen.getByRole('button', { name: 'Перевидати ключ…' }));
    await userEvent.click(screen.getByRole('button', { name: 'Так, перевидати' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('видайте для нього новий код підключення');
  });

  it('сервер, підключений за кодом: одразу пропонує новий код, без кнопки перевидачі', async () => {
    byCode = true;
    await openServer();
    await userEvent.click(screen.getByRole('button', { name: 'Перевидати ключ…' }));
    expect(screen.getByRole('link', { name: 'Видати код' })).toHaveAttribute('href', '#/add/a');
    expect(screen.queryByRole('button', { name: 'Так, перевидати' })).not.toBeInTheDocument();
    expect(screen.queryByText(/нічого робити не треба/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Скасувати' }));
    await userEvent.click(screen.getByRole('button', { name: 'Відкликати…' }));
    expect(screen.getByText(/Повернути сервер можна новим кодом підключення/)).toBeInTheDocument();
    expect(posts).toEqual([]);
  });

  it('viewer кнопок не бачить', async () => {
    role = 'viewer';
    await openServer();
    expect(screen.queryByRole('button', { name: 'Перевидати ключ…' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Відкликати…' })).not.toBeInTheDocument();
  });
});
