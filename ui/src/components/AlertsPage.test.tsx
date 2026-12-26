import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import App from '../App';
import { fleetNights, overview } from '../testData';
import type { AlertChannelState, AlertTestResult, UserRole } from '../types';

let role: UserRole;
let telegramOn: boolean;
let testResult: AlertTestResult;
let calls: Array<[string, string, unknown]>;
let telegramDelivery: Pick<AlertChannelState, 'lastSuccessAt' | 'lastFailure'>;
// Дозволяє побачити сторінку, поки запит ще триває.
let hold: Promise<void>;

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
const state = () => ({
  channels: ['discord', 'telegram', 'slack', 'teams', 'viber'].map((channel) => ({
    channel, configured: channel === 'telegram' || channel === 'viber', enabled: channel === 'telegram' ? telegramOn : channel !== 'viber', updatedAt: null, updatedBy: null,
    ...(channel === 'telegram' ? telegramDelivery : { lastSuccessAt: null, lastFailure: null }),
  })),
});

beforeEach(() => {
  role = 'admin';
  telegramOn = true;
  testResult = { delivered: true };
  calls = [];
  telegramDelivery = { lastSuccessAt: null, lastFailure: null };
  hold = Promise.resolve();
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method) {
      await hold;
      calls.push([init.method, url, init.body ? JSON.parse(String(init.body)) : undefined]);
    }
    if (url.endsWith('/auth/me')) return json({ username: 'u', role });
    if (url.includes('/alert-groups')) return json({ groups: [], available: { telegram: true, webhooks: [] }, uncoveredServerIds: [] });
    if (url.endsWith('/test')) return json(testResult);
    if (url.includes('/alert-channels')) {
      if (init?.method === 'PUT') telegramOn = (JSON.parse(String(init.body)) as { enabled: boolean }).enabled;
      return json(state());
    }
    if (url.includes('/admin/notifications')) return json({ notifications: [], nextBefore: null });
    return json(url.includes('/fleet/nights') ? fleetNights([]) : overview([]));
  }));
});
afterEach(() => vi.unstubAllGlobals());

async function openPage() {
  render(<App />);
  await userEvent.click((await screen.findAllByRole('link', { name: 'Сповіщення' }))[0]);
  await userEvent.click(await screen.findByRole('link', { name: 'Налаштувати сповіщення' }));
  return within(await screen.findByRole('group', { name: 'Telegram' }));
}

it('вимикає канал і попереджає, що активних не лишилося', async () => {
  const row = await openPage();
  await userEvent.click(row.getByRole('checkbox'));
  expect(await screen.findByText(/Сповіщення нікуди не надсилаються/)).toBeInTheDocument();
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

it.each([
  ['no_superadmin', 'суперадміністратора'],
  ['bad_response', 'незрозумілу відповідь'],
  ['rejected', 'код 3'],
] as const)('Viber: %s не радить перевіряти токен', async (reason, expected) => {
  await openPage();
  testResult = { delivered: false, reason, status: reason === 'rejected' ? 3 : null };
  const viber = within(screen.getByRole('group', { name: 'Viber' }));
  await userEvent.click(viber.getByRole('button'));
  const alert = await viber.findByRole('alert');
  expect(alert).toHaveTextContent(expected);
  expect(alert).not.toHaveTextContent('токен');
});

it('показує, що після запуску ще нічого не надсилалося', async () => {
  const row = await openPage();
  expect(row.getByText(/Після запуску монітора ще не надсилалося/)).toBeInTheDocument();
  expect(within(screen.getByRole('group', { name: 'Slack' })).queryByText(/ще не надсилалося/)).toBeNull();
});

it('показує відмову каналу з причиною та останнім успіхом', async () => {
  telegramDelivery = {
    lastSuccessAt: '2026-12-20T10:00:00.000Z',
    lastFailure: { at: '2026-12-25T10:00:00.000Z', reason: 'rejected', status: 401 },
  };
  const row = await openPage();
  const text = row.getByText(/Останнє надсилання не вдалося/);
  expect(text).toHaveTextContent('401');
  expect(text).toHaveTextContent('Останнє успішне');
});

it('після перевірного повідомлення стан каналу оновлюється', async () => {
  telegramDelivery = { lastSuccessAt: null, lastFailure: { at: '2026-12-20T10:00:00.000Z', reason: 'network', status: null } };
  const row = await openPage();
  telegramDelivery = { ...telegramDelivery, lastSuccessAt: '2026-12-25T10:00:00.000Z' };
  await userEvent.click(row.getByRole('button'));
  expect(await row.findByText(/^Востаннє надіслано/)).toHaveTextContent('Попередня помилка');
  expect(row.queryByText(/Останнє надсилання не вдалося/)).toBeNull();
});

it.each(['button', 'checkbox'] as const)('%s лишається доступним для фокуса, поки дія триває', async (control) => {
  const row = await openPage();
  let release = (): void => undefined;
  hold = new Promise((resolve) => (release = resolve));
  const element = row.getByRole(control);
  await userEvent.click(element);
  // Браузер забирає фокус з елемента, щойно той стає disabled.
  expect(element).toBeEnabled();
  expect(element).toHaveAttribute('aria-disabled', 'true');
  await userEvent.click(element);
  release();
  await waitFor(() => expect(element).toHaveAttribute('aria-disabled', 'false'));
  expect(element).toHaveFocus();
  expect(calls).toHaveLength(1);
});

it('глядач сторінки не бачить', async () => {
  role = 'viewer';
  render(<App />);
  await screen.findByRole('button', { name: 'Вийти' });
  expect(screen.queryByRole('button', { name: 'Сповіщення' })).toBeNull();
});
