import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import App from '../App';
import type { AlertTestResult, UserRole } from '../types';

let role: UserRole;
let telegramOn: boolean;
let testResult: AlertTestResult;
let calls: Array<[string, string, unknown]>;

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
const state = () => ({
  channels: ['discord', 'telegram', 'slack', 'teams', 'viber'].map((channel) => ({
    channel, configured: channel === 'telegram' || channel === 'viber', enabled: channel === 'telegram' ? telegramOn : channel !== 'viber', updatedAt: null, updatedBy: null,
  })),
});

beforeEach(() => {
  role = 'admin';
  telegramOn = true;
  testResult = { delivered: true };
  calls = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method) {
      calls.push([init.method, url, init.body ? JSON.parse(String(init.body)) : undefined]);
    }
    if (url.endsWith('/auth/me')) return json({ username: 'u', role });
    if (url.endsWith('/test')) return json(testResult);
    if (url.includes('/alert-channels')) {
      if (init?.method === 'PUT') telegramOn = (JSON.parse(String(init.body)) as { enabled: boolean }).enabled;
      return json(state());
    }
    return json({ servers: [], heartbeatExpectedIntervalMinutes: 60, heartbeatMissedThreshold: 2, backupOverdueHours: 30 });
  }));
});
afterEach(() => vi.unstubAllGlobals());

async function openPage() {
  render(<App />);
  await userEvent.click(await screen.findByRole('button', { name: 'Сповіщення' }));
  return within(await screen.findByRole('group', { name: 'Telegram' }));
}

it('вимикає канал і попереджає, що активних не лишилося', async () => {
  const row = await openPage();
  await userEvent.click(row.getByRole('checkbox'));
  expect(await screen.findByText(/Жодного каналу не ввімкнено/)).toBeInTheDocument();
  expect(calls).toEqual([['PUT', '/api/v1/admin/alert-channels/telegram', { enabled: false }]]);
});

it('неналаштований канал не можна ввімкнути чи перевірити', async () => {
  await openPage();
  const slack = within(screen.getByRole('group', { name: 'Slack' }));
  expect(slack.getByRole('checkbox')).toBeDisabled();
  expect(slack.getByRole('checkbox')).not.toBeChecked();
  expect(slack.queryByRole('button')).toBeNull();
});

it('показує результат перевірного повідомлення', async () => {
  const row = await openPage();
  await userEvent.click(row.getByRole('button', { name: 'Надіслати перевірне' }));
  expect(await row.findByText('Повідомлення надіслано.')).toBeInTheDocument();
  testResult = { delivered: false, reason: 'rejected', status: 403 };
  await userEvent.click(row.getByRole('button', { name: 'Надіслати перевірне' }));
  expect(await row.findByRole('alert')).toHaveTextContent('403');
});

it('Viber: код 10 веде до реєстрації каналу', async () => {
  await openPage();
  testResult = { delivered: false, reason: 'rejected', status: 10 };
  const viber = within(screen.getByRole('group', { name: 'Viber' }));
  await userEvent.click(viber.getByRole('button'));
  expect(await viber.findByRole('alert')).toHaveTextContent('viber-setup');
});

it('глядач сторінки не бачить', async () => {
  role = 'viewer';
  render(<App />);
  await screen.findByRole('button', { name: 'Вийти' });
  expect(screen.queryByRole('button', { name: 'Сповіщення' })).toBeNull();
});
