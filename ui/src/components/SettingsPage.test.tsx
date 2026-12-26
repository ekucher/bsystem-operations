import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import { fleetNights, overview, server } from '../testData';
import type { FleetStatus } from '../types';
import { viewKey } from '../view';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const status: FleetStatus = {
  columns: [{ key: 'backup', title: 'Резервна копія', hint: '' }, { key: 'sftp', title: 'Хмара', hint: '' }],
  servers: [{ serverId: 'a', state: 'error', lastSeenAt: null, other: null, cells: { backup: { state: 'ok', text: 'Гаразд', at: null }, sftp: { state: 'error', text: 'Збій', at: null } } }],
};

let fail = false;
beforeEach(() => {
  fail = false;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith('/auth/me')) return json({ username: 'viewer', role: 'viewer' });
    if (url === '/api/v1/admin/servers') return json(overview([server({ id: 'a' })]));
    if (url === '/api/v1/admin/fleet/status') return fail ? json({}, 500) : json(status);
    if (url.startsWith('/api/v1/admin/fleet/nights')) return json(fleetNights(['a']));
    if (url.includes('/admin/notifications')) return json({ notifications: [], nextBefore: null });
    throw new Error(`Unhandled fetch in test: ${url}`);
  }));
  window.location.hash = '#/settings';
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const raw = () => JSON.parse(localStorage.getItem(viewKey('viewer')) ?? '{}') as Record<string, unknown>;
const box = (name: string) => screen.getByRole('checkbox', { name });
const button = (name: string) => screen.getByRole('button', { name });

describe('налаштування', () => {
  it('пункт у головному меню й меню користувача; зміна діє одразу', async () => {
    const user = userEvent.setup();
    render(<App />);
    expect(await screen.findByRole('heading', { level: 1, name: 'Налаштування' })).toBeInTheDocument();
    expect(within(screen.getByRole('navigation')).getByRole('link', { name: 'Налаштування' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getAllByRole('link', { name: 'Налаштування' })).toHaveLength(2);
    await user.selectOptions(screen.getByRole('combobox', { name: /Перший екран/ }), 'status');
    expect(raw()).toEqual({ startPage: 'status' });
    expect(screen.getByText('Збережено')).toBeInTheDocument();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Світлий чи темний вигляд' }), 'dark');
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
    expect(localStorage.getItem('bsystem-ops-theme')).toBe('dark');
  });

  it('стовпці: збій видно, «Резервну копію» не прибрати, перестановка лишає фокус', async () => {
    const user = userEvent.setup();
    render(<App />);
    expect(await screen.findByText('Зараз тут збій: 1 сервер')).toBeInTheDocument();
    expect(box('Резервна копія')).toBeDisabled();
    expect(box('Резервна копія')).toHaveAccessibleDescription('показуємо завжди.');
    expect(box('Хмара')).toHaveAccessibleDescription('Зараз тут збій: 1 сервер');
    await user.click(box('Хмара'));
    expect(raw()).toEqual({ statusHidden: ['sftp'] });
    expect(box('Хмара')).not.toBeChecked();
    await user.click(box('Хмара'));
    expect(raw()).toEqual({ statusHidden: [] });

    expect(button('Вище: Резервна копія')).toHaveAttribute('aria-disabled', 'true');
    await user.click(button('Вище: Резервна копія'));
    expect(raw().statusOrder).toBeUndefined();
    for (const name of ['Вище: Хмара', 'Нижче: Хмара']) {
      await user.click(button(name));
      expect(button(name)).toHaveFocus();
    }
    expect(raw().statusOrder).toEqual(['backup', 'sftp']);
    expect(screen.getByText('Хмара: місце 2 з 2')).toBeInTheDocument();
  });

  it('«Повернути типові» з підтвердженням прибирає вигляд і тему', async () => {
    localStorage.setItem(viewKey('viewer'), JSON.stringify({ startPage: 'status' }));
    localStorage.setItem('bsystem-ops-theme', 'dark');
    localStorage.setItem('bsystem-ops-palette', 'ocean');
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'Повернути типові' }));
    expect(raw()).toEqual({ startPage: 'status' });
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Так, повернути' }));
    expect(localStorage.getItem(viewKey('viewer'))).toBeNull();
    expect(localStorage.getItem('bsystem-ops-theme')).toBeNull();
    expect(localStorage.getItem('bsystem-ops-palette')).toBeNull();
    expect(document.documentElement).toHaveAttribute('data-palette', 'emerald');
    expect(screen.getByRole('combobox', { name: /Перший екран/ })).toHaveValue('overview');
    expect(screen.getByText('Повернуто типові налаштування')).toBeInTheDocument();
  });

  it('зміна з іншої вкладки підхоплюється', async () => {
    render(<App />);
    await screen.findByRole('heading', { level: 1, name: 'Налаштування' });
    localStorage.setItem(viewKey('viewer'), JSON.stringify({ startPage: 'status' }));
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: viewKey('viewer') })); });
    expect(screen.getByRole('combobox', { name: /Перший екран/ })).toHaveValue('status');
  });

  it('сховище недоступне навіть для читання: типовий вигляд, екран працює', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
    render(<App />);
    expect(await screen.findByRole('combobox', { name: /Перший екран/ })).toHaveValue('overview');
    expect(await screen.findByRole('checkbox', { name: 'Хмара' })).toBeChecked();
  });

  it('кольорова тема діє одразу, не чіпає світлість і переживає перезавантаження', async () => {
    const user = userEvent.setup();
    const page = render(<App />);
    expect(await screen.findByRole('radio', { name: 'Смарагд' })).toBeChecked();
    const mode = document.documentElement.getAttribute('data-theme');
    await user.click(screen.getByRole('radio', { name: 'Океан' }));
    expect(document.documentElement).toHaveAttribute('data-palette', 'ocean');
    expect(document.documentElement).toHaveAttribute('data-theme', mode);
    page.unmount();
    render(<App />);
    expect(await screen.findByRole('radio', { name: 'Океан' })).toBeChecked();
    act(() => {
      localStorage.setItem('bsystem-ops-palette', 'невідома');
      window.dispatchEvent(new StorageEvent('storage', { key: 'bsystem-ops-palette' }));
    });
    expect(screen.getByRole('radio', { name: 'Смарагд' })).toBeChecked();
  });

  it('тема з іншої вкладки підхоплюється', async () => {
    render(<App />);
    await screen.findByRole('heading', { level: 1, name: 'Налаштування' });
    localStorage.setItem('bsystem-ops-theme', 'dark');
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'bsystem-ops-theme' })); });
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
  });

  it('новий порядок «Огляду» діє, хоч би що вибрали там раніше', async () => {
    window.location.hash = '#/';
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'Фільтри' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Сортування' }), 'code');
    await user.click(within(screen.getByRole('navigation')).getByRole('link', { name: 'Налаштування' }));
    await user.selectOptions(screen.getAllByRole('combobox', { name: 'Порядок серверів' })[0], 'name');
    await user.click(within(screen.getByRole('navigation')).getByRole('link', { name: 'Огляд' }));
    if (!screen.queryByRole('combobox', { name: 'Сортування' })) await user.click(await screen.findByRole('button', { name: 'Фільтри' }));
    expect(screen.getByRole('combobox', { name: 'Сортування' })).toHaveValue('name');
  });

  it('браузер не записав: сказано, а вигляд діє', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole('heading', { level: 1, name: 'Налаштування' });
    await user.click(box('Одразу показувати статистику за ночі'));
    expect(screen.getByText('Браузер не зберіг налаштування')).toBeInTheDocument();
    expect(box('Одразу показувати статистику за ночі')).toBeChecked();
  });

  it('список стовпців не прийшов — сказано, є повтор', async () => {
    fail = true;
    const user = userEvent.setup();
    render(<App />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Не вдалося отримати список стовпців.');
    fail = false;
    await user.click(button('Спробувати ще раз'));
    expect(await screen.findByRole('checkbox', { name: 'Хмара' })).toBeChecked();
  });
});
