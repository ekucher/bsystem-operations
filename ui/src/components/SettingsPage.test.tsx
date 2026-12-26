import { act, render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import { fleetNights, overview, server } from '../testData';
import type { FleetStatus } from '../types';
import { LAST_KEY } from '../useUserSettings';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const status: FleetStatus = {
  columns: [{ key: 'backup', title: 'Резервна копія', hint: '' }, { key: 'sftp', title: 'Хмара', hint: '' }],
  servers: [{ serverId: 'a', state: 'error', lastSeenAt: null, other: null, cells: { backup: { state: 'ok', text: 'Гаразд', at: null }, sftp: { state: 'error', text: 'Збій', at: null } } }],
};

let fail = false;
// Обліковий запис на «сервері».
let saved: Record<string, unknown> = {};
let refuse = 0;
const sent: Record<string, unknown>[] = [];
beforeEach(() => {
  fail = false;
  saved = {};
  refuse = 0;
  sent.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/auth/me')) return json({ username: 'viewer', role: 'viewer', settings: saved });
    if (url.endsWith('/auth/me/settings')) {
      const { username, settings } = JSON.parse(String(init!.body)) as { username: string; settings: Record<string, unknown> };
      expect([username, init!.method]).toEqual(['viewer', 'PATCH']);
      sent.push(settings);
      if (refuse) return json({ error: 'x' }, refuse);
      saved = Object.fromEntries(Object.entries({ ...saved, ...settings }).filter(([, v]) => v !== null));
      return new Response(null, { status: 204 });
    }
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

const raw = () => saved;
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
    expect(saved).toEqual({ startPage: 'status', theme: 'dark' });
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

  it('«Повернути типові» з підтвердженням прибирає вигляд, кольори й шрифт', async () => {
    saved = { startPage: 'status', theme: 'dark', palette: 'ocean', fontSize: 'huge' };
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'Повернути типові' }));
    expect(saved.startPage).toBe('status');
    expect(document.documentElement).toHaveAttribute('data-font', 'huge');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Так, повернути' }));
    expect(await screen.findByText('Повернуто типові налаштування')).toBeInTheDocument();
    expect(saved).toEqual({});
    expect(document.documentElement).toHaveAttribute('data-palette', 'emerald');
    expect(document.documentElement).toHaveAttribute('data-font', 'normal');
    expect(screen.getByRole('combobox', { name: /Перший екран/ })).toHaveValue('overview');
  });

  it('тема й шрифт діють одразу, не чіпають світлість; на новому комп’ютері — ті самі', async () => {
    const user = userEvent.setup();
    const page = render(<App />);
    expect(await screen.findByRole('radio', { name: 'Смарагд' })).toBeChecked();
    const mode = document.documentElement.getAttribute('data-theme');
    await user.click(screen.getByRole('radio', { name: 'Океан' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Розмір шрифту' }), 'Більший');
    for (const [name, value] of [['data-palette', 'ocean'], ['data-font', 'large'], ['data-theme', mode]]) {
      expect(document.documentElement).toHaveAttribute(name!, value);
    }
    page.unmount();
    localStorage.clear();
    render(<App />);
    expect(await screen.findByRole('radio', { name: 'Океан' })).toBeChecked();
    expect(screen.getByRole('combobox', { name: 'Розмір шрифту' })).toHaveValue('large');
  });

  it('вигляд попереднього користувача цього браузера не переходить до наступного', async () => {
    localStorage.setItem(LAST_KEY, JSON.stringify({ username: 'інший', settings: { theme: 'dark', palette: 'plum', startPage: 'status' } }));
    render(<App />);
    expect(await screen.findByRole('radio', { name: 'Смарагд' })).toBeChecked();
    expect(screen.getByRole('combobox', { name: 'Світлий чи темний вигляд' })).toHaveValue('system');
    expect(screen.getByRole('combobox', { name: /Перший екран/ })).toHaveValue('overview');
  });

  it('сервер не зберіг: зміна діє, про це сказано, наступна забирає її з собою', async () => {
    const user = userEvent.setup();
    render(<App />);
    refuse = 500;
    await user.click(await screen.findByRole('radio', { name: 'Пісок' }));
    expect(await screen.findByText(/Монітор не зберіг налаштування/)).toBeInTheDocument();
    expect(document.documentElement).toHaveAttribute('data-palette', 'sand');
    refuse = 0;
    await user.selectOptions(screen.getByRole('combobox', { name: 'Розмір шрифту' }), 'Дрібний');
    expect(await screen.findByText('Збережено')).toBeInTheDocument();
    expect(sent.at(-1)).toEqual({ palette: 'sand', fontSize: 'small' });
    refuse = 409;
    await user.click(screen.getByRole('radio', { name: 'Слива' }));
    expect(await screen.findByText(/ввійшов інший користувач/)).toBeInTheDocument();
  });

  it('сеанс закінчився під час збереження: після входу тієї самої людини зміна йде на сервер, іншої — ні', async () => {
    for (const [name, expected] of [['viewer', { palette: 'ocean' }], ['інший', {}]] as const) {
      saved = {};
      refuse = 0;
      let who = 'viewer';
      const answer = vi.mocked(fetch).getMockImplementation()!;
      vi.mocked(fetch).mockImplementation(async (input, init) => {
        if (!String(input).endsWith('/auth/login')) return answer(input, init);
        refuse = 0;
        who = name;
        return json({ username: who, role: 'viewer', settings: saved });
      });
      const user = userEvent.setup();
      const page = render(<App />);
      refuse = 401;
      await user.click(await screen.findByRole('radio', { name: 'Океан' }));
      await user.type(await screen.findByLabelText('Ім’я'), name);
      await user.type(screen.getByLabelText('Пароль'), 'test-password');
      await user.click(screen.getByRole('button', { name: 'Увійти' }));
      expect(await screen.findByRole('radio', { name: name === 'viewer' ? 'Океан' : 'Смарагд' })).toBeChecked();
      expect(saved).toEqual(expected);
      page.unmount();
      vi.mocked(fetch).mockImplementation(answer);
    }
  });

  it('запит, що завис до виходу, не затримує змін після входу й пізньою відмовою їх не скасовує', async () => {
    const answer = vi.mocked(fetch).getMockImplementation()!;
    let hang = true;
    let fail = () => {};
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/auth/me/settings') && hang) { hang = false; return new Promise<Response>((_, reject) => { fail = () => reject(new Error('timeout')); }); }
      if (url.endsWith('/auth/logout')) return new Response(null, { status: 204 });
      if (url.endsWith('/auth/login')) return json({ username: 'viewer', role: 'viewer', settings: saved });
      return answer(input, init);
    });
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole('radio', { name: 'Океан' }));
    await user.click(screen.getByRole('button', { name: 'Вийти' }));
    await user.type(await screen.findByLabelText('Ім’я'), 'viewer');
    await user.type(screen.getByLabelText('Пароль'), 'test-password');
    await user.click(screen.getByRole('button', { name: 'Увійти' }));
    await screen.findByRole('button', { name: 'Вийти' });
    act(() => { window.location.hash = '#/settings'; });
    await user.click(await screen.findByRole('radio', { name: 'Пісок' }));
    expect(await screen.findByText('Збережено')).toBeInTheDocument();
    expect(saved).toEqual({ palette: 'sand' });
    await act(async () => fail());
    await user.selectOptions(screen.getByRole('combobox', { name: 'Розмір шрифту' }), 'Дрібний');
    await waitFor(() => expect(saved).toEqual({ palette: 'sand', fontSize: 'small' }));
  });

  it('зміна з іншої вкладки: свого користувача — підхоплюється, чужого — ні', async () => {
    render(<App />);
    await screen.findByRole('heading', { level: 1, name: 'Налаштування' });
    const other = (username: string, settings: object) => act(() => {
      localStorage.setItem(LAST_KEY, JSON.stringify({ username, settings }));
      window.dispatchEvent(new StorageEvent('storage', { key: LAST_KEY }));
    });
    other('viewer', { startPage: 'status', theme: 'dark' });
    expect(screen.getByRole('combobox', { name: /Перший екран/ })).toHaveValue('status');
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
    other('хтось', { startPage: 'overview', theme: 'light' });
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
  });

  it('сховище браузера недоступне: типовий вигляд, екран працює', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
    render(<App />);
    expect(await screen.findByRole('combobox', { name: /Перший екран/ })).toHaveValue('overview');
    expect(await screen.findByRole('checkbox', { name: 'Хмара' })).toBeChecked();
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
