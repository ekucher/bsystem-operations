import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import { fleetNights, overview, server } from '../testData';
import { namesTime } from '../fmt';
import type { FleetStatus, StatusCell, StatusState } from '../types';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const AT = '2026-01-13T22:00:00.000Z';
const cell = (state: StatusState, patch: Partial<StatusCell> = {}): StatusCell => ({ state, text: state === 'none' ? 'Немає даних' : 'Гаразд', at: state === 'none' ? null : AT, ...patch });
const columns = [
  { key: 'backup', title: 'Резервна копія', hint: 'чи є свіжа копія' }, { key: 'sftp', title: 'Хмара', hint: 'чи передано копію поза сервер' }, { key: 'repair', title: 'Ремонт бази', hint: 'чи ремонтували базу' },
];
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
let role = 'viewer';
let saved: unknown = null;
let calls: string[] = [];
// Власні налаштування користувача.
let settings: object = {};
beforeEach(() => {
  settings = {};
  fail = false;
  role = 'viewer';
  saved = null;
  calls = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    if (url.endsWith('/auth/me')) return json({ username: role, role, settings });
    if (url === '/api/v1/admin/servers') return json(overview(servers));
    if (url === '/api/v1/admin/institutions/90000002/tags' && init?.method === 'PUT') { saved = JSON.parse(String(init.body)); return json({ tags: [] }); }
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
const codes = () => screen.getAllByRole('row').slice(1).map((row) => row.querySelector('.status-code')?.textContent);
const count = (text: RegExp) => within(screen.getByRole('list', { name: 'Кількість серверів за станом' })).getByText(text);

describe('стан серверів', () => {
  it('стовпці з API, кружечок зі станом і знаком, підсумок; спершу збої', async () => {
    render(<App />);
    const table = await screen.findByRole('table');
    const heads = within(table).getAllByRole('columnheader');
    // У шапці іконки, але назву стовпця читач екрана має.
    for (const [i, name] of ['Сервер', 'Резервна копія', 'Хмара', 'Ремонт бази', 'Останній зв’язок'].entries()) {
      expect(heads[i]).toHaveAccessibleName(name);
    }
    expect(heads.map((th) => th.querySelector('svg') !== null)).toEqual([false, true, true, true, false]);
    expect(names()).toEqual(['Лікарня «Ясен»', 'Клініка «Нива»', 'Клініка «Обрій»', 'Лікарня «Абрикос»']);
    expect(codes()).toEqual(['90000003', '90000002', '90000001', '90000004']);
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

  it('проблема без стовпця — біля назви, доступна мишею, Tab і стрілками', async () => {
    const user = userEvent.setup();
    render(<App />);
    const other = await screen.findByRole('button', { name: 'Інше: збій. Збій надсилання повідомлення' });
    await user.click(other);
    expect(screen.getByRole('dialog', { name: 'Інше' })).toHaveTextContent('Лікарня «Ясен»');
    await user.click(screen.getByRole('button', { name: 'Закрити' }));
    within(other.closest('tr')!).getByRole('link').focus();
    await user.tab();
    expect(other).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(within(other.closest('tr')!).getByRole('button', { name: /^Резервна копія/ })).toHaveFocus();
    await user.keyboard('{ArrowLeft}');
    expect(other).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('dialog', { name: 'Інше' })).toBeInTheDocument();
  });

  it('підказка іконки: наведення, фокус, дотик; Esc ховає', async () => {
    const user = userEvent.setup();
    render(<App />);
    const icon = await screen.findByRole('button', { name: 'Хмара' });
    expect(icon).not.toHaveAttribute('title');
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    await user.hover(icon);
    expect(screen.getByRole('tooltip')).toHaveTextContent('Хмарачи передано копію поза сервер');
    expect(icon).toHaveAccessibleDescription('чи передано копію поза сервер');
    // Миша переходить на саму підказку: вона не зникає.
    await user.hover(screen.getByRole('tooltip'));
    await new Promise((done) => setTimeout(done, 160));
    expect(screen.getByRole('tooltip')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    await user.pointer([{ keys: '[TouchA>]', target: icon }, { keys: '[/TouchA]' }]);
    expect(screen.getByRole('tooltip')).toBeInTheDocument();
    await user.pointer({ keys: '[TouchA]', target: document.body });
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    // Клавіатура: одна зупинка Tab на шапку, далі стрілки — й униз до кружечків.
    screen.getByRole('button', { name: 'Резервна копія' }).focus();
    await user.keyboard('{ArrowRight}');
    expect(icon).toHaveFocus();
    expect(screen.getByRole('tooltip')).toHaveTextContent('Хмара');
    await user.keyboard('{ArrowDown}');
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    expect(within(screen.getAllByRole('row')[1]).getByRole('button', { name: /^Хмара/ })).toHaveFocus();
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

  it('фільтри за назвою установи й кодом діють разом і лишаються після картки', async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole('table');
    const [name, code] = ['Назва установи', 'Код'].map((label) => screen.getByRole('searchbox', { name: label }));
    await user.type(name, 'обр клін');
    expect(names()).toEqual(['Клініка «Обрій»']);
    await user.clear(name);
    await user.type(name, 'лікарня');
    await user.type(code, '0003');
    expect(names()).toEqual(['Лікарня «Ясен»']);
    // Код у полі назви не шукається.
    await user.clear(code);
    await user.clear(name);
    await user.type(name, '90000001');
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Скинути умови' }));
    expect(names()).toHaveLength(4);
    expect(name).toHaveValue('');
    await user.type(code, '90000002');
    await user.click(within(screen.getByRole('navigation')).getByRole('link', { name: 'Огляд' }));
    await user.click(within(screen.getByRole('navigation')).getByRole('link', { name: 'Стан серверів' }));
    await screen.findByRole('table');
    expect(names()).toEqual(['Клініка «Нива»']);
  });

  it('тег закладу додає адміністратор просто з таблиці; глядач лише бачить', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<App />);
    await screen.findByRole('table');
    expect(screen.getByRole('button', { name: 'Відібрати за тегом Північ' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Теги: / })).not.toBeInTheDocument();
    unmount();
    role = 'admin';
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'Теги: Клініка «Нива»' }));
    const dialog = screen.getByRole('dialog', { name: 'Теги закладу' });
    await user.type(within(dialog).getByRole('combobox'), 'Новий{Enter}');
    await user.click(within(dialog).getByRole('button', { name: 'Зберегти' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(saved).toEqual({ names: ['Новий'] });
  });

  it('дані не прийшли — так і сказано, зеленого немає', async () => {
    fail = true;
    render(<App />);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Не вдалося отримати дані.'));
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });
});

describe('стан серверів: налаштовані стовпці', () => {
  const view = (patch: object) => { settings = patch; };
  const heads = () => within(screen.getByRole('table')).getAllByRole('columnheader').slice(1, -1).map((th) => th.textContent);

  it('порядок і приховування; стрілки ходять по тому, що лишилось', async () => {
    view({ statusOrder: ['repair', 'backup'], statusHidden: ['sftp'], statusSort: 'name' });
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole('table');
    expect(heads()).toEqual(['Ремонт бази', 'Резервна копія']);
    expect(screen.getByRole('combobox', { name: 'Сортування' })).toHaveValue('name');
    expect(screen.getByRole('table')).toHaveStyle({ '--n': '2' });
    expect(screen.queryByRole('button', { name: /^Хмара/ })).not.toBeInTheDocument();
    const row = screen.getAllByRole('row')[1];
    const first = within(row).getByRole('button', { name: /^Ремонт бази/ });
    expect(first).toHaveAttribute('tabindex', '0');
    first.focus();
    await user.keyboard('{ArrowRight}');
    expect(within(row).getByRole('button', { name: /^Резервна копія/ })).toHaveFocus();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Сортування' }), 'state');
    await user.type(screen.getByRole('searchbox', { name: 'Код' }), '1111');
    await user.click(screen.getByRole('button', { name: 'Скинути умови' }));
    expect(screen.getByRole('combobox', { name: 'Сортування' })).toHaveValue('name');
  });

  it('«Резервну копію» сховати не можна, навіть зіпсованим налаштуванням', async () => {
    view({ statusHidden: ['backup', 'sftp'] });
    render(<App />);
    await screen.findByRole('table');
    expect(heads()).toEqual(['Резервна копія', 'Ремонт бази']);
  });

  it('збій у прихованому стовпці повертає його, навіть коли сервер відібрано геть', async () => {
    view({ statusHidden: ['repair'] });
    status.servers[2].cells.repair = cell('error');
    try {
      const user = userEvent.setup();
      render(<App />);
      await screen.findByRole('table');
      await user.type(screen.getByRole('searchbox', { name: 'Код' }), '90000001');
      expect(heads()).toEqual(['Резервна копія', 'Хмара', 'Ремонт бази']);
      expect(screen.getByText(/Прибрано в налаштуваннях, але зараз там збій: «Ремонт бази» \(серверів: 1\)/)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Показати' })).not.toBeInTheDocument();
    } finally {
      status.servers[2].cells.repair = cell('ok');
    }
  });

  it('попередження в прихованому стовпці: про нього сказано, «Показати» відкриває', async () => {
    view({ statusHidden: ['repair'] });
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole('table');
    expect(heads()).toEqual(['Резервна копія', 'Хмара']);
    expect(screen.getByText('У прихованих стовпцях є попередження: «Ремонт бази» (серверів: 1).')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Показати' }));
    expect(heads()).toEqual(['Резервна копія', 'Хмара', 'Ремонт бази']);
    expect(screen.queryByText(/У прихованих стовпцях/)).not.toBeInTheDocument();
  });
});

it('час, уже названий у тексті, вдруге не показується', () => {
  const at = '2026-12-23T21:56:00.000Z';
  expect(namesTime('Обслуговування: немає свіжих даних з 23.12, 23:56', at)).toBe(true);
  expect(namesTime('Немає зв’язку з 23.12.2025, 23:56', '2025-12-23T21:56:00.000Z')).toBe(true);
  expect(namesTime('Не виконано за 7 днів', at)).toBe(false);
  expect(namesTime('Останній успіх 22.12, 23:56', at)).toBe(false);
});
