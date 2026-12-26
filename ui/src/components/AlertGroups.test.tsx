import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import { fleetNights, overview, server } from '../testData';
import type { AlertGroup, AlertGroups, UserRole } from '../types';

const tags = [{ id: 't1', name: 'Північ', color: 0 }];
const group = (patch: Partial<AlertGroup> = {}): AlertGroup => ({
  id: 'g1', name: 'Інженери', enabled: true, messenger: 'telegram', address: '-1001234567890', level: 'errors', connection: true, tagIds: null,
  configured: true, sharedChannel: null, serverCount: 1, updatedAt: '2026-12-26T10:00:00.000Z', updatedBy: 'admin', lastSuccessAt: null, lastFailure: null,
  ...patch,
});

let role: UserRole;
let data: AlertGroups;
let channelOn: boolean;
let reply: { status: number; body: unknown } | null;
let testReply: unknown;
let calls: Array<[string, string, unknown]>;
let requested: string[];
// Затримує відповідь на перший запит цього методу до /alert-groups; тіло фіксується в момент надсилання.
let hold: { method: string; until: Promise<void> } | null;
let release: () => void;

const holdNext = (method: string) => {
  hold = { method, until: new Promise<void>((resolve) => (release = resolve)) };
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

beforeEach(() => {
  role = 'admin';
  channelOn = true;
  data = { groups: [group()], available: { telegram: true, webhooks: [{ messenger: 'discord', name: 'Чергові' }] }, uncoveredServerIds: [] };
  reply = null;
  testReply = { delivered: true };
  calls = [];
  requested = [];
  hold = null;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    requested.push(url);
    if (method !== 'GET') calls.push([method, url, init?.body ? JSON.parse(String(init.body)) : undefined]);
    if (url.endsWith('/auth/me')) return json({ username: 'u', role });
    if (url.includes('/alert-channels')) return json({ channels: [{ channel: 'telegram', configured: true, enabled: channelOn, updatedAt: null, updatedBy: null, lastSuccessAt: null, lastFailure: null }] });
    if (url.includes('/alert-groups')) {
      if (url.endsWith('/test')) return json(testReply);
      if (method !== 'GET' && reply) return json(reply.body, reply.status);
      if (method === 'POST') data = { ...data, groups: [...data.groups, group({ ...JSON.parse(String(init!.body)), id: 'g2' })] };
      if (method === 'PUT') data = { ...data, groups: data.groups.map((g) => (url.endsWith(g.id) ? { ...g, ...JSON.parse(String(init!.body)) } : g)) };
      if (method === 'DELETE') data = { ...data, groups: data.groups.filter((g) => !url.endsWith(g.id)) };
      const answer = json(data, method === 'POST' ? 201 : 200);
      if (hold?.method === method) {
        const { until } = hold;
        hold = null;
        await until;
      }
      return answer;
    }
    if (url.includes('/admin/tags/')) return json({ error: 'tag_in_use', groups: ['Інженери'] }, 409);
    if (url.includes('/admin/notifications')) {
      const delivery = (channel: string, groupName: string | null) => ({ channel, groupName, status: 'delivered', reason: null });
      return json({
        notifications: [{ id: 1, serverId: 'a', institutionName: null, institutionCode: '1', hostname: 'h', title: 't', text: '', test: false, receivedAt: '2026-12-26T10:00:00.000Z', status: 'delivered',
          deliveries: [delivery('telegram:x', 'Інженери'), delivery('discord:y', null), delivery('discord-general', null)] }],
        nextBefore: null,
      });
    }
    if (url.includes('/fleet/status')) return json({ columns: [], servers: [] });
    if (url.includes('/fleet/nights')) return json(fleetNights(['a']));
    return json({ ...overview([server({ id: 'a', tags })]), tags: [{ ...tags[0], institutions: 1 }, { id: 't2', name: 'Порожній', color: 1, institutions: 0 }] });
  }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const poll = () => act(() => vi.advanceTimersByTimeAsync(30_000));
const groupReads = () => requested.filter((u) => u === '/api/v1/admin/alert-groups').length;

const open = (hash = '#/settings/alerts') => {
  window.location.hash = hash;
  render(<App />);
};
const row = async (name = 'Інженери') => within(await screen.findByRole('group', { name }));
const newDialog = async () => {
  await userEvent.click(await screen.findByRole('button', { name: 'Додати групу' }));
  return within(screen.getByRole('dialog'));
};

describe('групи колег', () => {
  it('розділ: вкладки, спільні налаштування, пункт меню активний', async () => {
    open();
    await row();
    const tabs = within(screen.getByRole('navigation', { name: 'Розділи налаштувань' }));
    expect(tabs.getByRole('link', { name: /Сповіщення/ })).toHaveAttribute('aria-current', 'page');
    expect(within(screen.getByRole('navigation', { name: 'Розділи' })).getByRole('link', { name: 'Налаштування' })).toHaveAttribute('aria-current', 'page');
    expect(screen.queryByRole('button', { name: 'Повернути типові' })).toBeNull();
    await userEvent.click(tabs.getByRole('link', { name: /Вигляд/ }));
    expect(await screen.findByRole('button', { name: 'Повернути типові' })).toBeInTheDocument();
    expect(within(screen.getByRole('navigation', { name: 'Розділи' })).getByRole('link', { name: 'Налаштування' })).toHaveAttribute('aria-current', 'page');
  });

  it('viewer: пояснення за прямою адресою, без перемикача й без запитів', async () => {
    role = 'viewer';
    open();
    expect(await screen.findByText('Сповіщення налаштовує адміністратор.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Мій вигляд' })).toHaveAttribute('href', '#/settings');
    expect(screen.getByRole('link', { name: 'Журнал доставки' })).toHaveAttribute('href', '#/alerts');
    expect(screen.queryByRole('navigation', { name: 'Розділи налаштувань' })).toBeNull();
    expect(requested.some((u) => /alert-(channels|groups)/.test(u))).toBe(false);
  });

  it('проблеми не виглядають справними', async () => {
    data.groups = [group({ configured: false, serverCount: 0, tagIds: ['t2'], sharedChannel: 'telegram', lastSuccessAt: '2026-12-20T10:00:00.000Z', lastFailure: { at: '2026-12-25T10:00:00.000Z', reason: 'rejected', status: 403 } })];
    open();
    const g = await row();
    expect(g.getByText(/Не налаштована/)).toHaveClass('error');
    expect(g.getByText(/немає жодного сервера/)).toHaveClass('warn');
    expect(g.getByText(/Останнє надсилання не вдалося/)).toHaveTextContent('403');
    expect(g.getByText(/уже є загальним каналом/)).toBeInTheDocument();
    expect(g.getByText(/Сервери з тегами: Порожній \(0 серверів\)/)).toBeInTheDocument();
    expect(g.queryByRole('button', { name: /Надіслати перевірне/ })).toBeNull();
  });

  it('порожньо й нічого не ввімкнено; про непокриті сервери лише коли щось увімкнено', async () => {
    data = { ...data, groups: [], uncoveredServerIds: ['a'] };
    channelOn = false;
    open();
    expect(await screen.findByText(/Груп ще немає/)).toBeInTheDocument();
    expect(screen.getByText(/Сповіщення нікуди не надсилаються/)).toBeInTheDocument();
    expect(screen.queryByText(/не дізнається ніхто/)).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Додати групу' })).toHaveLength(1);
  });

  it('непокриті сервери, коли канал увімкнено', async () => {
    data.uncoveredServerIds = ['a', 'b'];
    open();
    expect(await screen.findByText('Про зникнення цих серверів не дізнається ніхто: 2')).toBeInTheDocument();
  });

  it('створення: перевірка полів, тіло запиту, фокус на перевірному', async () => {
    const user = userEvent.setup();
    open();
    await row();
    const dialog = await newDialog();
    expect(dialog.getByRole('textbox', { name: 'Назва групи' })).toHaveFocus();
    expect(dialog.getByText(/Група одразу отримає/)).toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: 'Створити групу' }));
    expect(dialog.getByText('Введіть назву групи.')).toBeInTheDocument();
    expect(dialog.getByText('Введіть ідентифікатор чату.')).toBeInTheDocument();
    expect(dialog.getByRole('textbox', { name: 'Назва групи' })).toHaveAttribute('aria-invalid', 'true');
    await user.type(dialog.getByRole('textbox', { name: 'Назва групи' }), 'Керівники');
    await user.type(dialog.getByRole('textbox', { name: 'Ідентифікатор чату' }), '123');
    await user.click(dialog.getByRole('radio', { name: 'Лише з тегами' }));
    await user.click(dialog.getByRole('button', { name: 'Створити групу' }));
    expect(dialog.getByText(/Це не схоже на ідентифікатор/)).toBeInTheDocument();
    expect(dialog.getByText('Виберіть хоча б один тег.')).toBeInTheDocument();
    expect(dialog.getByRole('textbox', { name: 'Ідентифікатор чату' })).toHaveFocus();
    expect(calls).toEqual([]);

    await user.click(dialog.getByRole('checkbox', { name: 'Порожній' }));
    expect(dialog.getByText(/немає жодного сервера/)).toBeInTheDocument();
    await user.click(dialog.getByRole('checkbox', { name: 'Північ' }));
    expect(dialog.getByText('Зараз це 1 сервер.')).toBeInTheDocument();
    await user.clear(dialog.getByRole('textbox', { name: 'Ідентифікатор чату' }));
    await user.type(dialog.getByRole('textbox', { name: 'Ідентифікатор чату' }), '-100555');
    await user.click(dialog.getByRole('radio', { name: 'Усе, зокрема успішні копії' }));
    await user.click(dialog.getByRole('button', { name: 'Створити групу' }));
    expect(await screen.findByText('Групу створено')).toBeInTheDocument();
    expect(calls).toEqual([['POST', '/api/v1/admin/alert-groups', { name: 'Керівники', enabled: true, messenger: 'telegram', address: '-100555', level: 'all', connection: true, tagIds: ['t2', 't1'] }]]);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Надіслати перевірне: Керівники' })).toHaveFocus();
  });

  it('готовий канал іде назвою, а не адресою', async () => {
    const user = userEvent.setup();
    open();
    await row();
    const dialog = await newDialog();
    await user.type(dialog.getByRole('textbox', { name: 'Назва групи' }), 'Чергові');
    await user.click(dialog.getByRole('radio', { name: 'Готовий канал' }));
    await user.selectOptions(dialog.getByRole('combobox', { name: 'Канал' }), 'discord:Чергові');
    await user.click(dialog.getByRole('button', { name: 'Створити групу' }));
    await screen.findByText('Групу створено');
    expect(calls[0][2]).toMatchObject({ messenger: 'discord', address: 'Чергові', tagIds: null });
  });

  it.each([
    ['name_taken', 'Група з такою назвою вже є.', 'Назва групи'],
    ['address_taken', 'Цей чат уже є в групі «Інженери». Змініть ту групу.', 'Ідентифікатор чату'],
    ['not_configured', 'Telegram не налаштований на сервері монітора.', 'Ідентифікатор чату'],
    ['unknown_tag', /тегів уже немає/, null],
    ['group_limit', /Груп уже 20/, null],
  ] as const)('відмова %s пояснена біля поля', async (code, text, field) => {
    const user = userEvent.setup();
    reply = { status: 409, body: { error: code } };
    open();
    await row();
    const dialog = await newDialog();
    await user.type(dialog.getByRole('textbox', { name: 'Назва групи' }), 'Керівники');
    await user.type(dialog.getByRole('textbox', { name: 'Ідентифікатор чату' }), '-1001234567890');
    if (code === 'unknown_tag') {
      await user.click(dialog.getByRole('radio', { name: 'Лише з тегами' }));
      await user.click(dialog.getByRole('checkbox', { name: 'Північ' }));
    }
    await user.click(dialog.getByRole('button', { name: 'Створити групу' }));
    expect(await dialog.findByText(text)).toBeInTheDocument();
    if (field) {
      expect(dialog.getByRole('textbox', { name: field })).toHaveFocus();
      expect(dialog.getByRole('textbox', { name: field })).toHaveAccessibleDescription(text as string);
    }
  });

  it('клік по тлу не закриває вікно зі змінами', async () => {
    open();
    await row();
    const dialog = await newDialog();
    fireEvent.click(screen.getByRole('dialog'));
    expect(screen.queryByRole('dialog')).toBeNull();
    const again = await newDialog();
    expect(dialog).toBeDefined();
    await userEvent.type(again.getByRole('textbox', { name: 'Назва групи' }), 'а');
    fireEvent.click(screen.getByRole('dialog'));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('вмикач надсилає всі поля; вимкнена група пояснена', async () => {
    open();
    const g = await row();
    await userEvent.click(g.getByRole('checkbox', { name: 'Увімкнути групу Інженери' }));
    expect(await screen.findByText('Групу вимкнено')).toBeInTheDocument();
    expect(calls).toEqual([['PUT', '/api/v1/admin/alert-groups/g1', { name: 'Інженери', enabled: false, messenger: 'telegram', address: '-1001234567890', level: 'errors', connection: true, tagIds: null, updatedAt: '2026-12-26T10:00:00.000Z' }]]);
    expect(g.getByText(/Вимкнено: група нічого не отримує/)).toHaveTextContent('група одразу отримає');
  });

  it('перевірне повідомлення: відмова Telegram людською мовою', async () => {
    testReply = { delivered: false, reason: 'rejected', status: 400 };
    open();
    const g = await row();
    await userEvent.click(g.getByRole('button', { name: 'Надіслати перевірне: Інженери' }));
    expect(await g.findByRole('alert')).toHaveTextContent('Telegram не прийняв повідомлення.');
  });

  it('видалення з підтвердженням', async () => {
    open();
    const g = await row();
    await userEvent.click(g.getByRole('button', { name: 'Видалити: Інженери' }));
    expect(calls).toEqual([]);
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Видалити групу «Інженери»?' })).getByRole('button', { name: 'Так, видалити' }));
    expect(await screen.findByText('Групу видалено')).toBeInTheDocument();
    expect(calls).toEqual([['DELETE', '/api/v1/admin/alert-groups/g1', undefined]]);
  });

  it('журнал: назва групи, видалена група й загальний канал', async () => {
    open('#/alerts');
    for (const text of ['Група «Інженери»: доставлено', 'Видалена група: доставлено', 'Discord (general): доставлено']) {
      expect((await screen.findByText(text)).parentElement!.querySelector('.messenger')).toBeInTheDocument();
    }
  });

  it('журнал: нічого не ввімкнено — посилання на налаштування', async () => {
    data.groups = [];
    channelOn = false;
    open('#/alerts');
    expect(await screen.findByRole('link', { name: 'Налаштувати' })).toHaveAttribute('href', '#/settings/alerts');
  });

  it('тег із групи не видаляється, причину названо', async () => {
    open('#/tags');
    await userEvent.click((await screen.findAllByRole('button', { name: 'Видалити' }))[0]);
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Видалити' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('для групи «Інженери»');
  });

  it('опитування під час відкритого вікна не затирає введене; зміна йде зі знімком відкриття', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup();
    open();
    await user.click((await row()).getByRole('button', { name: 'Змінити: Інженери' }));
    const dialog = within(screen.getByRole('dialog'));
    const name = dialog.getByRole('textbox', { name: 'Назва групи' });
    await user.clear(name);
    await user.type(name, 'Моя назва');
    data = { ...data, groups: [group({ name: 'Чужа назва', updatedAt: '2026-12-26T11:00:00.000Z' })] };
    await poll();
    expect(await screen.findByRole('group', { name: 'Чужа назва' })).toBeInTheDocument();
    expect(name).toHaveValue('Моя назва');
    reply = { status: 409, body: { error: 'changed' } };
    data = { ...data, groups: [group({ name: 'Ще новіша', updatedAt: '2026-12-26T12:00:00.000Z' })] };
    await user.click(dialog.getByRole('button', { name: 'Зберегти' }));
    expect(await dialog.findByText(/Цю групу щойно змінив хтось інший/)).toBeInTheDocument();
    expect(await screen.findByRole('group', { name: 'Ще новіша' })).toBeInTheDocument();
    expect(name).toHaveValue('Моя назва');
    expect(calls[0][2]).toMatchObject({ name: 'Моя назва', updatedAt: '2026-12-26T10:00:00.000Z' });
  });

  it('жодного месенджера: пояснення замість кнопки', async () => {
    data = { ...data, groups: [], available: { telegram: false, webhooks: [] } };
    open();
    expect(await screen.findByText(/спершу треба підключити месенджер/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Додати групу' })).toBeNull();
  });

  it('вмикач застарілої групи: пояснення й перелік перечитано', async () => {
    reply = { status: 409, body: { error: 'changed' } };
    open();
    const g = await row();
    data = { ...data, groups: [group({ level: 'all' })] };
    const reads = groupReads();
    await userEvent.click(g.getByRole('checkbox'));
    expect(await g.findByRole('alert')).toHaveTextContent('Групу щойно змінив хтось інший. Перевірте й спробуйте ще раз.');
    expect(await g.findByText(/зокрема успішні копії/)).toBeInTheDocument();
    expect(groupReads()).toBeGreaterThan(reads);
    expect(screen.queryByText('Групу вимкнено')).toBeNull();
  });

  it('опитування, надіслане до зміни, її не перекриває', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    open();
    const g = await row();
    const reads = groupReads();
    holdNext('GET');
    await poll();
    await waitFor(() => expect(groupReads()).toBeGreaterThan(reads));
    await userEvent.click(g.getByRole('checkbox'));
    expect(await screen.findByText('Групу вимкнено')).toBeInTheDocument();
    await act(async () => release());
    expect(g.getByRole('checkbox')).not.toBeChecked();
  });

  it('відповідь на закрите вікно не закриває інше', async () => {
    data.groups = [group(), group({ id: 'g2', name: 'Керівники' })];
    open();
    await userEvent.click((await row()).getByRole('button', { name: 'Змінити: Інженери' }));
    holdNext('PUT');
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Зберегти' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Скасувати' }));
    await userEvent.click((await row('Керівники')).getByRole('button', { name: 'Змінити: Керівники' }));
    await act(async () => release());
    expect(await screen.findByText('Зміни збережено')).toBeInTheDocument();
    expect(within(screen.getByRole('dialog')).getByRole('textbox', { name: 'Назва групи' })).toHaveValue('Керівники');
  });

  it.each(['-0', '-0123', '100'])('ідентифікатор %s не приймається', async (value) => {
    open();
    await row();
    const dialog = await newDialog();
    await userEvent.type(dialog.getByRole('textbox', { name: 'Ідентифікатор чату' }), value);
    await userEvent.click(dialog.getByRole('button', { name: 'Створити групу' }));
    expect(dialog.getByText(/Це не схоже на ідентифікатор/)).toBeInTheDocument();
    expect(calls).toEqual([]);
  });

  it('об’єднання тегів називає групи колег', async () => {
    data.groups = [group({ tagIds: ['t2'] }), group({ id: 'g2', name: 'Без тегів' })];
    open('#/tags');
    await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Об’єднати тег Північ з' }), 't2');
    await userEvent.click(screen.getAllByRole('button', { name: 'Об’єднати' })[0]);
    const dialog = within(screen.getByRole('dialog'));
    expect(await dialog.findByText('Група «Інженери» почне отримувати сповіщення про заклади обох тегів.')).toBeInTheDocument();
    expect(dialog.getByRole('button', { name: 'Об’єднати' })).toBeEnabled();
  });
});
