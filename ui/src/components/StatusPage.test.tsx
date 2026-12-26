import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import { fleetNights, overview, server } from '../testData';
import type { FleetStatus, StatusCell, StatusState } from '../types';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const AT = '2026-01-13T22:00:00.000Z';
const cell = (state: StatusState, patch: Partial<StatusCell> = {}): StatusCell => ({ state, text: state === 'none' ? 'Немає даних' : 'Гаразд', at: state === 'none' ? null : AT, ...patch });
const columns = [{ key: 'backup', title: 'Резервна копія' }, { key: 'sftp', title: 'Хмара' }, { key: 'repair', title: 'Ремонт бази' }];
const servers = [
  server({ id: 'ok', institution_code: '90000001', institution_name: 'Клініка «Обрій»' }),
  server({ id: 'warn', institution_code: '90000002', institution_name: 'Клініка «Нива»', hostname: 'DEMO-SRV-02', product_type: 'VETOFFICE' }),
  server({ id: 'bad', institution_code: '90000003', institution_name: 'Лікарня «Ясен»', tags: [{ id: 't1', name: 'Північ', color: 0 }] }),
  server({ id: 'new', institution_code: '90000004', institution_name: 'Лікарня «Абрикос»' }),
];
const status: FleetStatus = {
  columns,
  servers: [
    { serverId: 'ok', state: 'ok', lastSeenAt: AT, other: null, cells: { backup: cell('ok'), sftp: cell('none', { text: 'Вимкнено на цьому сервері' }), repair: cell('ok') } },
    { serverId: 'warn', state: 'warning', lastSeenAt: AT, other: null, cells: { backup: cell('ok'), sftp: cell('ok'), repair: cell('warning', { text: 'Не виконано за 7 днів', meaning: 'Базу мають ремонтувати щотижня.', action: 'Перегляньте журнал.', tech: 'крок «Реставрація моделі»' }) } },
    { serverId: 'bad', state: 'error', lastSeenAt: null, other: cell('error', { text: 'Збій надсилання повідомлення' }), cells: { backup: cell('ok'), sftp: cell('ok'), repair: cell('ok') } },
    { serverId: 'new', state: 'none', lastSeenAt: AT, other: null, cells: { backup: cell('none'), sftp: cell('none'), repair: cell('none') } },
  ],
};

let fail = false;
let calls: string[] = [];
beforeEach(() => {
  fail = false;
  calls = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (url.endsWith('/auth/me')) return json({ username: 'viewer', role: 'viewer' });
    if (url === '/api/v1/admin/servers') return json(overview(servers));
    if (url === '/api/v1/admin/fleet/status') return fail ? json({}, 500) : json(status);
    if (url.startsWith('/api/v1/admin/fleet/nights')) return json(fleetNights(servers.map((s) => s.id)));
    if (url.includes('/admin/notifications')) return json({ notifications: [], nextBefore: null });
    throw new Error(`Unhandled fetch in test: ${url}`);
  }));
  window.location.hash = '#/status';
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.location.hash = '';
});

const names = () => screen.getAllByRole('row').slice(1).map((row) => within(row).getByRole('link').textContent);
const count = (text: RegExp) => within(screen.getByRole('list', { name: 'Кількість серверів за станом' })).getByText(text);

describe('стан серверів', () => {
  it('стовпці з API, кружечок зі станом і знаком, підсумок; спершу збої', async () => {
    render(<App />);
    const table = await screen.findByRole('table');
    expect(within(table).getAllByRole('columnheader').map((th) => th.textContent)).toEqual(['Сервер', 'Резервна копія', 'Хмара', 'Ремонт бази', 'Останній зв’язок']);
    expect(names()).toEqual(['Лікарня «Ясен»', 'Клініка «Нива»', 'Клініка «Обрій»', 'Лікарня «Абрикос»']);
    expect(count(/^Збій/)).toHaveTextContent('Збій: 1');
    expect(count(/^Попередження/)).toHaveTextContent('Попередження: 1');
    expect(count(/^Гаразд/)).toHaveTextContent('Гаразд: 1');
    expect(count(/^Немає даних/)).toHaveTextContent('Немає даних або вимкнено: 1');
    // Кожен стан має назву, а не лише колір; сірий зеленим не названо.
    expect(screen.getByRole('button', { name: 'Ремонт бази: попередження. Не виконано за 7 днів' })).toHaveAttribute('title', 'Ремонт бази: Не виконано за 7 днів · 14.01, 00:00');
    const off = screen.getByRole('button', { name: 'Хмара: немає даних або вимкнено. Вимкнено на цьому сервері' });
    expect(off.querySelector('.dot-none')).not.toBeNull();
    expect(off.querySelector('svg')).toBeNull();
    expect(within(screen.getByRole('navigation')).getByRole('link', { name: 'Стан серверів' })).toHaveAttribute('aria-current', 'page');
    expect(calls.filter((url) => url.endsWith('/fleet/status')).length).toBeLessThanOrEqual(2);
  });

  it('натиск і клавіатура: пояснення з порадою, далі фокус повертається', async () => {
    const user = userEvent.setup();
    render(<App />);
    const mark = await screen.findByRole('button', { name: /Не виконано за 7 днів/ });
    const first = within(mark.closest('tr')!).getByRole('button', { name: /^Резервна копія/ });
    first.focus();
    await user.keyboard('{ArrowRight}{ArrowRight}');
    expect(mark).toHaveFocus();
    await user.keyboard('{Enter}');
    const dialog = screen.getByRole('dialog', { name: 'Ремонт бази' });
    expect(dialog).toHaveTextContent('Клініка «Нива»');
    expect(dialog).toHaveTextContent('Коли: 14.01, 00:00');
    expect(dialog).toHaveTextContent('Що означає: Базу мають ремонтувати щотижня.');
    expect(dialog).toHaveTextContent('Що робити: перегляньте журнал.');
    expect(within(dialog).getByRole('link', { name: 'Відкрити картку сервера' })).toHaveAttribute('href', '#/server/warn');
    await user.click(within(dialog).getByRole('button', { name: 'Закрити' }));
    expect(mark).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    expect(within(screen.getAllByRole('row')[1]).getByRole('button', { name: /^Ремонт бази/ })).toHaveFocus();
  });

  it('проблема без стовпця — біля назви', async () => {
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'Інше: збій. Збій надсилання повідомлення' }));
    expect(screen.getByRole('dialog', { name: 'Інше' })).toHaveTextContent('Лікарня «Ясен»');
  });

  it('пошук, продукт, теги й сортування звужують таблицю та підсумок, екран лишається', async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole('table');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Сортування' }), 'name');
    expect(names()).toEqual(['Клініка «Нива»', 'Клініка «Обрій»', 'Лікарня «Абрикос»', 'Лікарня «Ясен»']);
    await user.type(screen.getByRole('searchbox', { name: /Знайти сервер/ }), 'лікарня');
    expect(window.location.hash).toBe('#/status');
    expect(names()).toEqual(['Лікарня «Абрикос»', 'Лікарня «Ясен»']);
    expect(count(/^Попередження/)).toHaveTextContent('Попередження: 0');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Продукт' }), 'VETOFFICE');
    await user.click(screen.getByRole('button', { name: 'Скинути умови' }));
    expect(names()).toHaveLength(4);
    await user.click(screen.getByRole('checkbox', { name: 'Північ' }));
    expect(names()).toEqual(['Лікарня «Ясен»']);
    expect(window.location.hash).toBe('#/status?tags=t1');
  });

  it('дані не прийшли — так і сказано, зеленого немає', async () => {
    fail = true;
    render(<App />);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Не вдалося отримати дані.'));
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });
});
