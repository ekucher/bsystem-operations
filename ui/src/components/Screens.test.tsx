import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import { card, fleetNights, overview, server } from '../testData';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const one = server({ institution_name: 'Лабораторія «Зразок»', tags: [{ id: 't1', name: 'Північ', color: 0 }] });
const code = { id: 'c1', institutionName: 'Нова лабораторія', institutionCode: '00000002', productType: 'LIMS', status: 'active', serverId: null, usedServerId: null, createdAt: '2026-12-26T00:00:00.000Z', expiresAt: '2027-01-02T00:00:00.000Z', usedAt: null };
const recovery = {
  server: { id: one.id, hostname: one.hostname, institutionCode: one.institution_code, institutionName: one.institution_name, productType: 'LIMS' },
  copies: [{ generationId: '20261225_230000', finishedAt: '2026-12-25T21:10:00.000Z', dataAt: '2026-12-25T21:00:00.000Z', published: 3, enabled: 3, sftp: 'error', smb: 'off' }],
  lastFailedRun: null, baza: [], contact: null,
};

let posted: { url: string; body: unknown }[];
let requested: string[];
let role: string;
let used: boolean;

beforeEach(() => {
  posted = [];
  requested = [];
  role = 'admin';
  used = false;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    requested.push(url);
    if (init?.method && init.method !== 'GET') {
      posted.push({ url, body: init.body ? JSON.parse(String(init.body)) : null });
      return url.endsWith('/enrollment-codes') ? json({ code: 'X', connectionString: 'https://monitor.example/#X', enrollmentCode: code }, 201) : json({ error: 'tag_exists', tagId: 't2' }, 409);
    }
    if (url.endsWith('/auth/me')) return json({ username: role, role });
    if (url.includes('/fleet/nights')) return json(fleetNights([one.id]));
    if (url.includes('/runs')) {
      const run = (eventId: number, finishedAt: string, result: string) => ({ eventId, task: 'ARCHIV', startedAt: finishedAt, finishedAt, durationMs: null, result, text: 'копія' });
      return json({ from: '2026-12-25T10:00:00.000Z', to: '2026-12-26T10:00:00.000Z', plan: null, lastHeartbeatAt: null, runs: [run(2, '2026-12-25T21:00:00.000Z', 'error'), run(1, '2026-11-26T21:00:00.000Z', 'ok')] });
    }
    if (url.endsWith('/recovery')) return json(recovery);
    if (url.includes('/admin/events')) return json({ events: [], next: null });
    if (url.includes('/admin/notifications')) return json({ notifications: [], nextBefore: null });
    if (url.includes('/enrollment-codes')) return json({ codes: used ? [{ ...code, status: 'used', usedServerId: one.id }] : [] });
    if (url.includes('/alert-channels')) return json({ channels: [] });
    if (url.endsWith('/admin/servers')) return json({ ...overview([one]), tags: [{ id: 't1', name: 'Північ', color: 0, institutions: 1 }, { id: 't2', name: 'Південь', color: 1, institutions: 2 }] });
    return json(card(one));
  }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const open = (hash: string) => {
  window.location.hash = hash;
  render(<App />);
};

describe('екрани 1.1', () => {
  it('аварія: невдала копія в хмарі не пропонується як джерело', async () => {
    open(`#/server/${one.id}/recovery`);
    expect(await screen.findByRole('heading', { name: 'Аварія: з чого відновлювати' })).toBeInTheDocument();
    expect(screen.getAllByText(/20261225_230000/).length).toBeGreaterThan(0);
    expect(screen.getByText('створено')).toBeInTheDocument();
    expect(screen.queryByText('копія є')).not.toBeInTheDocument();
    expect(screen.queryByText(/-Source SFTP -StagingPath/)).not.toBeInTheDocument();
    expect(screen.getByText('Контакт не вказано.')).toBeInTheDocument();
  });

  it('події: без відбору періоду — остання доба із проблемами, теги йдуть у запит', async () => {
    open('#/events?tags=t1');
    expect(await screen.findByText('За цими умовами подій немає.')).toBeInTheDocument();
    expect(requested).toContain('/api/v1/admin/events?days=1&result=bad&tags=t1');
    await userEvent.click(screen.getByRole('button', { name: 'Скинути умови' }));
    await waitFor(() => expect(requested).toContain('/api/v1/admin/events?days=1&result=bad'));
  });

  it('додавання сервера: перевірка полів, код один раз, після підключення — посилання на сервер', async () => {
    open('#/add');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Створити код' }));
    expect(screen.getByText('Код закладу — 8 цифр')).toBeInTheDocument();
    expect(posted).toEqual([]);

    await user.type(screen.getByLabelText('Назва закладу'), 'Нова лабораторія');
    await user.type(screen.getByLabelText('Код закладу'), '00000002');
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await user.click(screen.getByRole('button', { name: 'Створити код' }));
    expect(await screen.findByText('https://monitor.example/#X')).toBeInTheDocument();
    expect(posted[0].body).toEqual({ institutionName: 'Нова лабораторія', institutionCode: '00000002', productType: 'LIMS' });
    used = true;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await screen.findByRole('link', { name: 'Відкрити сервер' })).toHaveAttribute('href', `#/server/${one.id}`);
  });

  it('теги: однакова назва пропонує об’єднання', async () => {
    open('#/tags');
    const user = userEvent.setup();
    const field = await screen.findByRole('textbox', { name: 'Нова назва тегу Північ' });
    await user.clear(field);
    await user.type(field, 'південь');
    await user.click(screen.getAllByRole('button', { name: 'Перейменувати' })[0]);
    expect(await screen.findByRole('alert')).toHaveTextContent('об’єднати');
    expect(screen.getByRole('combobox', { name: 'Об’єднати тег Північ з' })).toHaveValue('t2');
  });

  it('viewer: сповіщення без каналів, без кнопок додавання', async () => {
    role = 'viewer';
    open('#/alerts');
    expect(await screen.findByText('Повідомлень ще не було.')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Загальні канали' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Додати сервер/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Налаштувати сповіщення' })).not.toBeInTheDocument();
    expect(requested.some((u) => u.includes('alert-channels') || u.includes('alert-groups'))).toBe(false);
  });

  it('розклад: останній запуск — найновіший, хоч би в якому порядку прийшли', async () => {
    open(`#/server/${one.id}/schedule`);
    const row = (await screen.findByRole('cell', { name: 'Резервна копія' })).closest('tr')!;
    expect(row).toHaveTextContent('25.12');
    expect(row).toHaveTextContent('збій');
  });

  it('настінний екран: без кнопок дій і контактів', async () => {
    open('#/wall');
    expect(await screen.findByRole('link', { name: 'Вийти з настінного екрана' })).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});
