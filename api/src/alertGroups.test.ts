import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AlertTargets } from './alertChannels.js';
import { AlertGroupStore, type AlertGroup } from './alertGroups.js';
import type { AlertGroupWebhook } from './config.js';
import { createDiskSpaceCheck } from './diskSpace.js';
import { InstitutionStore } from './institutions.js';
import { MonitorState } from './monitorState.js';
import { GIVE_UP_MS, NotificationStore } from './notificationStore.js';
import { NotificationWorker } from './notificationWorker.js';
import { runOfflineCheck, scheduleOfflineMonitor } from './offlineMonitor.js';
import { scheduleNotificationCleanup } from './retention.js';
import type { AlertGroupInput, NotificationRequest } from './schemas.js';
import { buildTestApp, createTestUser } from './testUtils.js';
import { hashSecret } from './crypto.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = Date.parse('2026-12-25T10:00:00Z');
// Адреси вигадані; fetch підмінено, назовні нічого не йде.
const BOT_TOKEN = `1:${'x'.repeat(30)}`;
const TELEGRAM: AlertTargets = { telegram: { botToken: BOT_TOKEN, chatId: '-1' } };
const DISCORD: AlertTargets = { discord: { url: 'https://discord.test/shared' } };
const WEBHOOKS: AlertGroupWebhook[] = [
  { messenger: 'discord', name: 'Інженери', url: 'https://discord.test/engineers' },
  { messenger: 'discord', name: 'Спільний', url: 'https://discord.test/shared' },
  { messenger: 'slack', name: 'Керівництво', url: 'https://slack.test/chiefs' },
  { messenger: 'teams', name: 'Чергові', url: 'https://teams.test/duty' },
];

type Fetch = (url: string, init: { body: string; signal: AbortSignal }) => Promise<Response>;
let fetchMock: ReturnType<typeof vi.fn<Fetch>>;
const reply = (status: number, headers: Record<string, string> = {}) => new Response(null, { status, headers });

beforeEach(() => {
  vi.useFakeTimers({ now: START });
  fetchMock = vi.fn<Fetch>(async () => reply(204));
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const iso = (ms = Date.now()) => new Date(ms).toISOString();
// Куди (chat_id або кінець адреси) → перший рядок повідомлення.
const sent = () =>
  fetchMock.mock.calls.map(([url, init]) => {
    const body = JSON.parse(init.body);
    const text = String(body.content ?? body.text ?? body.attachments?.[0].content.body[0].text);
    return [body.chat_id ?? url.split('/').at(-1), text.split('\n')[0].replaceAll('\\', '').replaceAll('**', '')] as [string, string];
  });
// «SRV-01 офлайн» / «SRV-01 онлайн» за чатами.
const connection = () => sent().map(([to, text]) => `${to} ${/· (\S+):/.exec(text)![1]} ${text.includes('знову') ? 'онлайн' : 'офлайн'}`);

const INPUT: AlertGroupInput = {
  name: 'Інженери', enabled: true, messenger: 'telegram', address: '-100', level: 'errors', connection: true, tagIds: null,
};

async function setup(alertTargets: AlertTargets = TELEGRAM) {
  vi.useRealTimers();
  const ctx = buildTestApp({ alertTargets, alertGroupWebhooks: [...WEBHOOKS] });
  const admin = await createTestUser(ctx.repository, 'admin', 'test-password');
  vi.useFakeTimers({ now: START });
  const store = new AlertGroupStore(ctx.db, ctx.repository, ctx.config);
  const institutions = new InstitutionStore(ctx.db, ctx.repository);
  const notifications = new NotificationStore(ctx.db);
  const group = (overrides: Partial<AlertGroupInput> = {}): AlertGroup => {
    expect(store.create({ ...INPUT, ...overrides }, admin.id, iso())).toBeNull();
    return ctx.repository.listAlertGroups().find(({ name }) => name === (overrides.name ?? INPUT.name))!;
  };
  const change = (id: string, overrides: Partial<AlertGroupInput>) => {
    const { name, enabled, messenger, address, level, connection: about, tagIds, updatedAt } = store.get(id)!;
    return store.update(id, { name, enabled, messenger, address, level, connection: about, tagIds, updatedAt, ...overrides }, admin.id, iso());
  };
  const server = (hostname: string, code: string, silentMs = 3 * HOUR) => {
    const id = randomUUID();
    const at = iso(Date.now() - silentMs);
    ctx.repository.upsertPendingServer({ id, institutionCode: code, productType: 'LIMS', hostname, claim: 'c', now: at });
    ctx.repository.approveServer(id, at);
    const apiKey = ctx.repository.issueApiKey(id, hashSecret('c'), at)!;
    ctx.repository.touchHeartbeat(id, at);
    return { id, apiKey };
  };
  const tags = (code: string, ...names: string[]) => institutions.setTags(code, names, admin.id, iso()).map(({ id }) => id);
  const state = { monitor: ctx.monitor };
  return {
    ...ctx, admin, store, institutions, notifications, group, change, server, tags,
    check: () => runOfflineCheck(ctx.repository, ctx.config, new Date(), state.monitor),
    restart: () => void (state.monitor = new MonitorState()),
    alive: (id: string) => ctx.repository.touchHeartbeat(id, iso()),
    marks: (channel: string) => [...ctx.repository.listOfflineAlerts(channel as 'telegram').keys()],
    worker: () => new NotificationWorker(notifications, ctx.repository, ctx.config, state.monitor),
    channel: (name: 'telegram' | 'discord' | 'discord-general', enabled: boolean) =>
      store.setSharedEnabled(name, enabled, admin.id, iso()),
  };
}

describe('кому надсилати повідомлення закладу', () => {
  async function accepted(ctx: Awaited<ReturnType<typeof setup>>, apiKey: string, overrides: Partial<NotificationRequest> = {}) {
    vi.useRealTimers();
    const notificationId = randomUUID();
    const res = await request(ctx.app).post('/api/v1/notifications').set('X-Api-Key', apiKey).send({
      schemaVersion: 1, notificationId, occurredAt: iso(), route: 'alerts', severity: 'ERROR', title: 't', text: 'x', ...overrides,
    });
    expect(res.status).toBe(202);
    const { deliveries } = ctx.notifications.list({ limit: 200 }).notifications.find((n) => n.notificationId === notificationId)!;
    return deliveries.map(({ channel, groupName }) => groupName ?? channel);
  }

  it.each([
    ['errors', ['ERROR', 'CRITICAL']],
    ['warnings', ['WARNING', 'ERROR', 'CRITICAL']],
    ['all', ['SUCCESS', 'WARNING', 'ERROR', 'CRITICAL']],
  ] as const)('рівень %s — за важливістю, незалежно від route', async (level, wanted) => {
    const ctx = await setup();
    ctx.channel('telegram', false);
    ctx.group({ level });
    const { apiKey } = ctx.server('A', '01');
    for (const route of ['alerts', 'general'] as const) {
      for (const severity of ['SUCCESS', 'WARNING', 'ERROR', 'CRITICAL'] as const) {
        const channels = await accepted(ctx, apiKey, { route, severity });
        expect([route, severity, channels.includes('Інженери')]).toEqual([route, severity, (wanted as readonly string[]).includes(severity)]);
      }
    }
  });

  it('теги: будь-який із; вимкнена, ненадана в .env і чужа група рядка не мають', async () => {
    const ctx = await setup({});
    const [north] = ctx.tags('01', 'Північ');
    const [south] = ctx.tags('02', 'Південь');
    ctx.tags('03', 'Інше');
    const hook = { messenger: 'discord', address: 'Інженери' } as const;
    ctx.group({ ...hook, tagIds: [north, south] });
    ctx.group({ name: 'Північ', messenger: 'slack', address: 'Керівництво', tagIds: [north] });
    ctx.group({ name: 'Вимкнена', messenger: 'teams', address: 'Чергові', enabled: false });
    ctx.config.alertGroupWebhooks.push({ messenger: 'slack', name: 'Зникне', url: 'https://slack.test/gone' });
    ctx.group({ name: 'Зламана', messenger: 'slack', address: 'Зникне' });
    ctx.config.alertGroupWebhooks.pop();
    const servers = ['01', '02', '03', '04'].map((code) => ctx.server(`SRV-${code}`, code));
    const got = [];
    for (const { apiKey } of servers) got.push(await accepted(ctx, apiKey));
    expect(got).toEqual([['Інженери', 'Північ'], ['Інженери'], [], []]);
  });

  it('чат спільного каналу: повідомлення один раз, а без нього — від групи', async () => {
    const ctx = await setup({ ...DISCORD, 'discord-general': { url: 'https://discord.test/engineers' } });
    ctx.group({ name: 'Спільний', messenger: 'discord', address: 'Спільний', level: 'all' });
    ctx.group({ name: 'Звіти', messenger: 'discord', address: 'Інженери', level: 'all' });
    const { apiKey } = ctx.server('A', '01');
    expect(await accepted(ctx, apiKey)).toEqual(['discord', 'Звіти']);
    expect(await accepted(ctx, apiKey, { route: 'general' })).toEqual(['discord-general', 'Спільний']);
    ctx.channel('discord', false);
    ctx.channel('discord-general', false);
    expect(await accepted(ctx, apiKey)).toEqual(['discord', 'Спільний', 'Звіти']);
    expect(await accepted(ctx, apiKey, { route: 'general' })).toEqual(['discord-general', 'Спільний', 'Звіти']);
  });
});

describe('зв’язок: зміни посеред епізоду', () => {
  it('«офлайн» — серверам відбору; «знову онлайн» — і тому, що вже поза ним; новий у відборі — тривога', async () => {
    const ctx = await setup();
    ctx.channel('telegram', false);
    const [north] = ctx.tags('01', 'Північ');
    ctx.group({ tagIds: [north] });
    const inside = ctx.server('IN', '01');
    const outside = ctx.server('OUT', '02');
    await ctx.check();
    await ctx.check();
    expect(connection()).toEqual(['-100 IN офлайн']);

    ctx.tags('01');
    ctx.tags('02', 'Північ');
    await ctx.check();
    expect(connection()).toEqual(['-100 IN офлайн', '-100 OUT офлайн']);
    vi.advanceTimersByTime(MINUTE);
    ctx.alive(inside.id);
    ctx.alive(outside.id);
    await ctx.check();
    await ctx.check();
    expect(connection().slice(2).sort()).toEqual(['-100 IN онлайн', '-100 OUT онлайн']);
    vi.advanceTimersByTime(3 * HOUR);
    await ctx.check();
    expect(connection().slice(4)).toEqual(['-100 OUT офлайн']);
  });

  it('нова адреса: новий чат отримує чинні «офлайн» без хибного «онлайн»', async () => {
    const ctx = await setup();
    ctx.channel('telegram', false);
    const { id, destination } = ctx.group();
    const back = ctx.server('BACK', '01');
    ctx.server('DEAD', '02');
    await ctx.check();
    vi.advanceTimersByTime(MINUTE);
    ctx.alive(back.id);
    expect(ctx.change(id, { address: '-200' })).toBeNull();
    expect(ctx.marks(destination)).toEqual([]);
    await ctx.check();
    await ctx.check();
    expect(connection().slice(2)).toEqual(['-200 DEAD офлайн']);
  });

  it.each([
    ['вимкнено', { enabled: false }, { enabled: true }],
    ['без зв’язку', { connection: false }, { connection: true }],
  ])('%s: мітки стираються, після ввімкнення хибного «онлайн» немає', async (_name, off, on) => {
    const ctx = await setup();
    ctx.channel('telegram', false);
    const { id, destination } = ctx.group();
    const server = ctx.server('A', '01');
    await ctx.check();
    ctx.change(id, off);
    await ctx.check();
    expect(ctx.marks(destination)).toEqual([]);
    vi.advanceTimersByTime(MINUTE);
    ctx.alive(server.id);
    ctx.change(id, on);
    await ctx.check();
    expect(connection()).toEqual(['-100 A офлайн']);
  });

  it.each([
    ['вимкнення', (ctx: Awaited<ReturnType<typeof setup>>, id: string) => void ctx.change(id, { enabled: false })],
    ['без зв’язку', (ctx: Awaited<ReturnType<typeof setup>>, id: string) => void ctx.change(id, { connection: false })],
    ['видалення', (ctx: Awaited<ReturnType<typeof setup>>, id: string) => void ctx.store.delete(id, ctx.admin.id, iso())],
    ['нова адреса', (ctx: Awaited<ReturnType<typeof setup>>, id: string) => void ctx.change(id, { address: '-200' })],
  ])('%s під час відправки зупиняє чергу, і чужих міток не лишається', async (name, act) => {
    const ctx = await setup();
    ctx.channel('telegram', false);
    const { id, destination } = ctx.group();
    for (const n of ['1', '2', '3']) ctx.server(`S-${n}`, n);
    fetchMock.mockImplementationOnce(async () => {
      act(ctx, id);
      return reply(204);
    });
    await ctx.check();
    expect(connection()).toHaveLength(1);
    await ctx.check();
    expect(ctx.marks(destination)).toEqual([]);
    expect(connection().slice(1).map((line) => line.split(' ')[0])).toEqual(name === 'нова адреса' ? ['-200', '-200', '-200'] : []);
  });

  it('групу видалили, поки монітор чекав на свій чат: туди вже не пише', async () => {
    const ctx = await setup();
    ctx.channel('telegram', false);
    const { id, destination } = ctx.group();
    ctx.server('A', '01');
    let release = (): void => undefined;
    const busy = ctx.monitor.exclusive(destination, () => new Promise<void>((resolve) => (release = resolve)));
    const check = ctx.check();
    ctx.store.delete(id, ctx.admin.id, iso());
    release();
    await Promise.all([busy, check]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('перезапуск і база без запису: ні дубля, ні втрати', async () => {
    const ctx = await setup();
    ctx.channel('telegram', false);
    ctx.group();
    const server = ctx.server('A', '01');
    ctx.db.exec("CREATE TRIGGER disk_full BEFORE INSERT ON offline_alerts BEGIN SELECT RAISE(FAIL, 'full'); END");
    await ctx.check();
    expect(fetchMock).not.toHaveBeenCalled();
    ctx.db.exec('DROP TRIGGER disk_full');
    await ctx.check();
    ctx.restart();
    await ctx.check();
    expect(connection()).toEqual(['-100 A офлайн']);
    vi.advanceTimersByTime(MINUTE);
    ctx.alive(server.id);
    ctx.restart();
    await ctx.check();
    await ctx.check();
    expect(connection().slice(1)).toEqual(['-100 A онлайн']);
  });

  it('після довгого простою живий сервер групі «офлайн» не дає', async () => {
    const ctx = await setup();
    ctx.channel('telegram', false);
    ctx.group();
    const alive = ctx.server('ALIVE', '01', 3 * HOUR);
    ctx.server('DEAD', '02', 3 * HOUR);
    const timer = scheduleOfflineMonitor(ctx.repository, ctx.config, ctx.monitor);
    await vi.advanceTimersByTimeAsync(20 * MINUTE);
    ctx.alive(alive.id);
    await vi.advanceTimersByTimeAsync(30 * MINUTE);
    clearInterval(timer);
    expect(connection()).toEqual(['-100 DEAD офлайн']);
  });
});

describe('спільний канал і група в одному чаті', () => {
  it.each([
    ['telegram', TELEGRAM, { messenger: 'telegram', address: '-1' }, '-1'],
    ['discord', DISCORD, { messenger: 'discord', address: 'Спільний' }, 'shared'],
  ] as const)('%s: один раз; після вимкнення спільного — без дубля й без втраченого «онлайн», і назад так само', async (channel, targets, address, chat) => {
    const ctx = await setup(targets);
    ctx.group(address);
    const servers = ['A', 'B'].map((host, i) => ctx.server(host, String(i)));
    await ctx.check();
    await ctx.check();
    const offline = [`${chat} A офлайн`, `${chat} B офлайн`];
    expect(connection().sort()).toEqual(offline);
    ctx.channel(channel, false);
    await ctx.check();
    vi.advanceTimersByTime(MINUTE);
    ctx.alive(servers[0].id);
    await ctx.check();
    expect(connection().slice(2)).toEqual([`${chat} A онлайн`]);
    ctx.channel(channel, true);
    await ctx.check();
    vi.advanceTimersByTime(MINUTE);
    ctx.alive(servers[1].id);
    await ctx.check();
    await ctx.check();
    expect(connection().slice(3)).toEqual([`${chat} B онлайн`]);
  });
});

describe('одна смуга Telegram', () => {
  it('водночас не більш як один запит монітора, спільний чат перший; вебхуки паралельно', async () => {
    const ctx = await setup({ ...TELEGRAM, ...DISCORD });
    for (const n of ['2', '3', '4']) ctx.group({ name: `Г${n}`, address: `-${n}` });
    ctx.group({ name: 'Вебхук', messenger: 'slack', address: 'Керівництво' });
    ctx.server('A', '01');
    ctx.server('B', '02');
    let active = 0;
    let most = 0;
    const at = new Map<string, number>();
    fetchMock.mockImplementation(async (url) => {
      at.set(url, at.get(url) ?? Date.now());
      if (!url.includes('telegram')) return reply(204);
      most = Math.max(most, (active += 1));
      await new Promise((resolve) => setTimeout(resolve, 100));
      active -= 1;
      return reply(200);
    });
    const checks = [ctx.check()];
    // Група, створена посеред відправки, другої смуги не відкриває.
    ctx.group({ name: 'Г5', address: '-5' });
    checks.push(ctx.check());
    await vi.advanceTimersByTimeAsync(5_000);
    await Promise.all(checks);
    expect(most).toBe(1);
    expect(connection().filter((line) => line.startsWith('-')).map((line) => line.split(' ')[0])).toEqual(['-1', '-1', '-2', '-2', '-3', '-3', '-4', '-4']);
    expect([...at.values()]).toEqual([START, START, START]);
    const next = ctx.check();
    await vi.advanceTimersByTimeAsync(5_000);
    await next;
    expect(connection().slice(-2).map((line) => line.split(' ')[0])).toEqual(['-5', '-5']);
  });

  it('нова тривога спільного чату під час довгої смуги груп чекає щонайбільше на одне повідомлення; звірка з групою того самого чату лишається', async () => {
    const ctx = await setup();
    // Група з чатом спільного каналу — остання.
    for (const n of ['2', '3', '1']) ctx.group({ name: `Г${n}`, address: `-${n}` });
    const servers = Array.from({ length: 8 }, (_, i) => ctx.server(`S${i}`, `${i}`));
    let active = 0;
    let most = 0;
    const at: Array<[string, number]> = [];
    fetchMock.mockImplementation(async () => {
      most = Math.max(most, (active += 1));
      await new Promise((resolve) => setTimeout(resolve, 9_000));
      active -= 1;
      at.push([connection()[at.length], Date.now()]);
      return reply(200);
    });
    const checks = [ctx.check()];
    await vi.advanceTimersByTimeAsync(8 * 9_000 + 12_000);
    expect(sent().map(([to]) => to)).toEqual([...Array(8).fill('-1'), '-2', '-2']);
    ctx.server('NEW', 'new');
    ctx.alive(servers[0].id);
    checks.push(ctx.check());
    const asked = Date.now();
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    await Promise.all(checks);
    const done = (line: string) => at.find(([text]) => text === line)![1] - asked;
    expect(Math.max(done('-1 NEW офлайн'), done('-1 S0 онлайн'))).toBeLessThanOrEqual(3 * 9_000);
    const last = ctx.check();
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    await last;
    expect(most).toBe(1);
    const lines = connection();
    expect(new Set(lines).size).toBe(lines.length);
    // S0 озвався, поки групи чекали: «офлайн» про нього встигла отримати лише перша.
    expect(lines.filter((line) => line.includes(' S0 ')).sort()).toEqual(['-1 S0 онлайн', '-1 S0 офлайн', '-2 S0 онлайн', '-2 S0 офлайн'].sort());
    for (const chat of ['-1', '-2', '-3']) expect(lines).toContain(`${chat} NEW офлайн`);
    const own = ctx.repository.listAlertGroups()[2];
    expect(ctx.marks(own.destination).sort()).toEqual(ctx.marks('telegram').sort());
  });

  it('спільний канал почав чергу, поки група чекала на свій чат: група пропускає його', async () => {
    const ctx = await setup();
    const { destination } = ctx.group();
    ctx.server('A', '01');
    let release = (): void => undefined;
    const busy = ctx.monitor.exclusive(destination, () => new Promise<void>((resolve) => (release = resolve)));
    const checks = [ctx.check()];
    await vi.advanceTimersByTimeAsync(0);
    ctx.server('B', '02');
    let active = 0;
    let most = 0;
    fetchMock.mockImplementation(async () => {
      most = Math.max(most, (active += 1));
      await new Promise((resolve) => setTimeout(resolve, 9_000));
      active -= 1;
      return reply(200);
    });
    checks.push(ctx.check());
    release();
    await vi.advanceTimersByTimeAsync(MINUTE);
    await Promise.all([busy, ...checks]);
    expect(most).toBe(1);
    expect(connection()).toEqual(['-1 A офлайн', '-1 B офлайн', '-100 A офлайн']);
  });

  it('спільний канал спрацював лише наступним тиком: група того самого чату з попереднього тику не повторює', async () => {
    const ctx = await setup();
    ctx.group({ name: 'Повільна', address: '-2' });
    ctx.group({ address: '-1' });
    ctx.server('A', '01');
    fetchMock.mockImplementation(async (_url, init) => {
      if (init.body.includes('"-2"')) await new Promise((resolve) => setTimeout(resolve, 9_000));
      return reply(200);
    });
    fetchMock.mockImplementationOnce(async () => reply(500));
    const checks = [ctx.check()];
    await vi.advanceTimersByTimeAsync(5_000);
    checks.push(ctx.check());
    await vi.advanceTimersByTimeAsync(MINUTE);
    await Promise.all(checks);
    expect(connection()).toEqual(['-1 A офлайн', '-2 A офлайн', '-1 A офлайн']);
  });

  it('«знову онлайн» у чат спільного каналу і групи — один раз', async () => {
    const ctx = await setup();
    ctx.group({ address: '-1' });
    const server = ctx.server('A', '01');
    await ctx.check();
    vi.advanceTimersByTime(MINUTE);
    ctx.alive(server.id);
    await ctx.check();
    await ctx.check();
    expect(connection()).toEqual(['-1 A офлайн', '-1 A онлайн']);
  });

  it.each([
    ['бота вилучено', 403, 'Forbidden: bot was kicked from the group chat', 1],
    ['хибний токен', 401, 'Unauthorized', 1],
    ['чату немає', 400, 'Bad Request: chat not found', 1],
    ['стала супергрупою', 400, 'Bad Request: group chat was upgraded to a supergroup chat', 1],
    ['негодящий текст', 400, 'Bad Request: message text is empty', 5],
  ])('зламана група (%s): %i, запитів за тик — не на кожен сервер', async (_name, status, description, requests) => {
    const ctx = await setup();
    ctx.channel('telegram', false);
    ctx.group({ name: 'Г2', address: '-2' });
    ctx.group({ name: 'Г3', address: '-3' });
    for (let i = 0; i < 5; i += 1) ctx.server(`S${i}`, `${i}`);
    fetchMock.mockImplementation(async (_url, init) =>
      init.body.includes('"-2"') ? new Response(JSON.stringify({ ok: false, error_code: status, description }), { status }) : reply(200));
    await ctx.check();
    const to = (chat: string) => sent().filter(([address]) => address === chat).length;
    expect([to('-2'), to('-3')]).toEqual([requests, 5]);
    fetchMock.mockImplementation(async () => reply(200));
    await ctx.check();
    expect([to('-2'), to('-3')]).toEqual([requests + 5, 5]);
  });

  it('один відхилений текст групу не глушить: решта доходить', async () => {
    const ctx = await setup();
    ctx.channel('telegram', false);
    ctx.group();
    for (const host of ['A', 'BAD', 'C']) ctx.server(host, host);
    fetchMock.mockImplementation(async (_url, init) => reply(init.body.includes('BAD') ? 400 : 200));
    await ctx.check();
    await ctx.check();
    expect(connection().filter((line) => !line.includes('BAD')).sort()).toEqual(['-100 A офлайн', '-100 C офлайн']);
  });

  it('смуга груп укладається в інтервал перевірки, а черга йде по колу: останні групи не голодують', async () => {
    const ctx = await setup();
    ctx.channel('telegram', false);
    for (const n of ['2', '3', '4']) ctx.group({ name: `Г${n}`, address: `-${n}` });
    for (let i = 0; i < 40; i += 1) ctx.server(`S${i}`, `${i}`);
    ctx.repository.saveMonitorCheck(iso());
    const at: Array<[string, number]> = [];
    fetchMock.mockImplementation(async (_url, init) => {
      at.push([JSON.parse(init.body).chat_id, Math.floor((Date.now() - START) / (5 * MINUTE))]);
      await new Promise((resolve) => setTimeout(resolve, 9_000));
      return reply(200);
    });
    const timer = scheduleOfflineMonitor(ctx.repository, ctx.config, ctx.monitor);
    await vi.advanceTimersByTimeAsync(24 * MINUTE);
    clearInterval(timer);
    // Одна група — 6 хв, тож за тик не вміщується навіть вона.
    const chats = (tick: number) => [...new Set(at.filter(([, n]) => n === tick).map(([chat]) => chat))];
    expect([0, 1, 2].map(chats)).toEqual([['-2'], ['-3'], ['-4']]);
    expect(chats(3)).toEqual(['-2', '-3', '-4']);
    const lines = connection();
    expect([lines.length, new Set(lines).size]).toEqual([120, 120]);
    expect(console.warn).not.toHaveBeenCalledWith(expect.stringContaining('skipping this tick'));
  });

  it('збій чи пауза однієї групи не чіпає решти, зокрема спільного чату', async () => {
    const ctx = await setup();
    ctx.group({ name: 'Г2', address: '-2' });
    ctx.group({ name: 'Г3', address: '-3' });
    ctx.server('A', '01');
    fetchMock.mockImplementation(async (_url, init) =>
      init.body.includes('"-2"') ? reply(429, { 'Retry-After': '900' }) : reply(200));
    await ctx.check();
    ctx.server('B', '02');
    vi.advanceTimersByTime(5 * MINUTE);
    await ctx.check();
    expect(connection()).toEqual(['-1 A офлайн', '-2 A офлайн', '-3 A офлайн', '-1 B офлайн', '-3 B офлайн']);
    const [second] = ctx.repository.listAlertGroups();
    expect(ctx.monitor.delivery(second.destination)).toMatchObject({ lastSuccessAt: null, lastFailure: { reason: 'rate_limited' } });
    expect(ctx.monitor.delivery('telegram').lastFailure).toBeNull();
    fetchMock.mockImplementation(async () => reply(200));
    vi.advanceTimersByTime(11 * MINUTE);
    await ctx.check();
    expect(connection().slice(5).sort()).toEqual(['-2 A офлайн', '-2 B офлайн']);
  });

  it('вебхук групи просить зачекати секунду: за той самий тик доходять усі', async () => {
    const ctx = await setup({});
    ctx.group({ messenger: 'discord', address: 'Інженери' });
    const names = Array.from({ length: 13 }, (_, i) => `S${i + 10}`);
    names.forEach((name) => ctx.server(name, name.slice(1)));
    const delivered: string[] = [];
    let calls = 0;
    fetchMock.mockImplementation(async (_url, init) => {
      if ((calls += 1) % 6 === 0) return reply(429, { 'Retry-After': '1' });
      delivered.push(/· (\S+):/.exec(JSON.parse(init.body).content)![1]);
      return reply(204);
    });
    const tick = ctx.check();
    await vi.advanceTimersByTimeAsync(MINUTE);
    await tick;
    expect(calls).toBe(15);
    expect(delivered.sort()).toEqual(names);
  });

  it.each([2, 7, 8, 9])('Viber: код %i стосується самого каналу — одна спроба за перевірку', async (status) => {
    const ctx = await setup({});
    ctx.config.alertGroupWebhooks.push({ messenger: 'viber', name: 'Свій', authToken: 'group-viber-token-001' });
    ctx.group({ messenger: 'viber', address: 'Свій' });
    ['A', 'B'].forEach((name, i) => ctx.server(name, `0${i}`));
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ status }), { status: 200 }));
    await ctx.check();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('Viber: група пише своїм токеном; спільний канал із тим самим токеном — один раз; незареєстрований — одна спроба', async () => {
    const ctx = await setup({ viber: { authToken: 'shared-viber-token-01' } });
    ctx.config.alertGroupWebhooks.push(
      { messenger: 'viber', name: 'Свій', authToken: 'group-viber-token-001' },
      { messenger: 'viber', name: 'Той-самий', authToken: 'shared-viber-token-01' },
      { messenger: 'viber', name: 'Новий', authToken: 'fresh-viber-token-001' },
    );
    ctx.group({ messenger: 'viber', address: 'Свій' });
    ctx.group({ name: 'Дубль', messenger: 'viber', address: 'Той-самий' });
    ctx.group({ name: 'Новий', messenger: 'viber', address: 'Новий' });
    ['A', 'B'].forEach((name, i) => ctx.server(name, `0${i}`));
    const calls: string[] = [];
    fetchMock.mockImplementation(async (url, init) => {
      const { auth_token: token } = JSON.parse(init.body);
      calls.push(`${url.split('/').at(-1)} ${token}`);
      const status = token.startsWith('fresh') ? 10 : 0;
      return new Response(JSON.stringify({ status, members: [{ id: 'x', role: 'superadmin' }] }), { status: 200 });
    });
    await ctx.check();
    const count = (what: string) => calls.filter((call) => call === what).length;
    expect([count('post group-viber-token-001'), count('post shared-viber-token-01'), count('get_account_info fresh-viber-token-001')]).toEqual([2, 2, 1]);
    const fresh = ctx.repository.listAlertGroups().find(({ name }) => name === 'Новий')!;
    expect(ctx.monitor.delivery(fresh.destination).lastFailure).toMatchObject({ reason: 'rejected', status: 10 });
    const logged = JSON.stringify(vi.mocked(console.error).mock.calls.flat().map(String));
    expect(logged).toContain('code 10');
    expect(logged).not.toMatch(/viber-token/);
  });

  it('сервер озвався, поки група чекала черги: хибного «офлайн» немає', async () => {
    const ctx = await setup();
    ctx.group();
    const server = ctx.server('A', '01');
    fetchMock.mockImplementationOnce(async () => {
      vi.setSystemTime(Date.now() + MINUTE);
      ctx.alive(server.id);
      return reply(200);
    });
    await ctx.check();
    await ctx.check();
    expect(connection()).toEqual(['-1 A офлайн', '-1 A онлайн']);
  });

  it('помилка бази під час перевірки однієї групи не зупиняє наступної', async () => {
    const ctx = await setup();
    ctx.channel('telegram', false);
    const broken = ctx.group({ name: 'Г2', address: '-2' });
    ctx.group({ name: 'Г3', address: '-3' });
    ctx.server('A', '01');
    const list = ctx.repository.listOfflineAlerts.bind(ctx.repository);
    vi.spyOn(ctx.repository, 'listOfflineAlerts').mockImplementation((channel) => {
      if (channel === broken.destination) throw new Error('broken');
      return list(channel);
    });
    await ctx.check();
    expect(connection()).toEqual(['-3 A офлайн']);
    expect(ctx.monitor.runs.size).toBe(0);
  });
});

describe('черга груп', () => {
  const add = (ctx: Awaited<ReturnType<typeof setup>>, serverId: string, title: string, channels: string[], severity: NotificationRequest['severity'] = 'ERROR') => {
    const notificationId = randomUUID();
    ctx.notifications.accept(
      serverId,
      { schemaVersion: 1, notificationId, occurredAt: iso(), route: 'alerts', severity, title, text: 'x', bravoVersion: undefined, test: undefined },
      channels.map((channel) => ({ channel: channel as 'telegram', enabled: true })),
      new Date(),
    );
    return () => ctx.notifications.list({ limit: 200 }).notifications.find((n) => n.notificationId === notificationId)!;
  };

  it('виправлена адреса доставляє відкладене одразу, історія лишається за групою', async () => {
    const ctx = await setup();
    const { id, destination } = ctx.group();
    const server = ctx.server('A', '01');
    const first = add(ctx, server.id, 'перше', [destination]);
    const worker = ctx.worker();
    fetchMock.mockImplementation(async () => reply(403));
    await worker.step(destination);
    expect(first()).toMatchObject({ status: 'pending', deliveries: [{ reason: 'rejected', httpStatus: 403, groupName: 'Інженери' }] });
    fetchMock.mockImplementation(async () => reply(200));
    ctx.change(id, { address: '-200' });
    expect(ctx.db.prepare('SELECT * FROM channel_slots').all()).toEqual([]);
    worker.tick();
    await vi.advanceTimersByTimeAsync(0);
    expect(sent().at(-1)![0]).toBe('-200');
    expect(first()).toMatchObject({ status: 'delivered', deliveries: [{ groupName: 'Інженери' }] });
    ctx.change(id, { messenger: 'discord', address: 'Інженери', name: 'Чергові' });
    expect(first().deliveries[0]).toMatchObject({ groupName: 'Чергові', status: 'delivered' });
  });

  it('адресу змінили посеред невдалої відправки: пауза старої нового чату не стосується', async () => {
    const ctx = await setup();
    const { id, destination } = ctx.group();
    const row = add(ctx, ctx.server('A', '01').id, 'x', [destination]);
    const worker = ctx.worker();
    fetchMock.mockImplementationOnce(async () => {
      ctx.change(id, { address: '-200' });
      return reply(403);
    });
    await worker.step(destination);
    expect(row().deliveries[0]).toMatchObject({ status: 'pending', nextAttemptAt: null });
    await worker.step(ctx.store.get(id)!.destination);
    expect(row().status).toBe('delivered');
    await ctx.check();
    expect(ctx.db.prepare('SELECT channel FROM channel_slots').pluck().all()).toEqual([ctx.store.get(id)!.destination]);
  });

  it('нова адреса — чат спільного каналу: те, що він уже має, не повторюється', async () => {
    const ctx = await setup();
    const { id, destination } = ctx.group();
    const server = ctx.server('A', '01');
    const both = add(ctx, server.id, 'обом', ['telegram', destination]);
    const own = add(ctx, server.id, 'групі', [destination]);
    ctx.change(id, { address: '-1' });
    expect([both().deliveries.map((d) => d.channel), own().deliveries.length]).toEqual([['telegram'], 1]);
  });

  it('вимкнення й видалення: черга — channel_off, далі нічого не йде', async () => {
    const ctx = await setup();
    const one = ctx.group();
    const two = ctx.group({ name: 'Друга', address: '-2' });
    const row = add(ctx, ctx.server('A', '01').id, 'x', [one.destination, two.destination]);
    ctx.change(one.id, { enabled: false });
    expect(ctx.store.delete(two.id, ctx.admin.id, iso())).toBe(true);
    expect(row()).toMatchObject({
      status: 'stored',
      deliveries: [
        { status: 'skipped', reason: 'channel_off', groupName: 'Інженери' },
        { status: 'skipped', reason: 'channel_off', groupName: null, channel: two.destination },
      ],
    });
    const worker = ctx.worker();
    worker.start();
    await vi.advanceTimersByTimeAsync(10_000);
    await worker.stop();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(ctx.repository.isAlertChannelEnabled(two.destination)).toBe(false);
  });

  it('групу видалили посеред відправки: доставлене лишається доставленим, збій її не повертає', async () => {
    const ctx = await setup();
    for (const [status, expected] of [[200, 'delivered'], [500, 'stored']] as const) {
      const { id, destination } = ctx.group();
      const row = add(ctx, ctx.server('A', '01').id, 'x', [destination]);
      fetchMock.mockImplementationOnce(async () => {
        ctx.store.delete(id, ctx.admin.id, iso());
        return reply(status);
      });
      await ctx.worker().step(destination);
      expect(row().status).toBe(expected);
    }
  });

  it('вебхук зник із .env: чекає 72 год, далі channel_off; чинна група закінчує звичайним строком', async () => {
    const ctx = await setup();
    const gone = ctx.group({ messenger: 'discord', address: 'Інженери' });
    const live = ctx.group({ name: 'Жива', address: '-2' });
    const row = add(ctx, ctx.server('A', '01').id, 'x', [gone.destination, live.destination]);
    ctx.config.alertGroupWebhooks.splice(0);
    const worker = ctx.worker();
    fetchMock.mockImplementation(async () => reply(500));
    worker.tick();
    await vi.advanceTimersByTimeAsync(0);
    expect(sent().map(([to]) => to)).toEqual(['-2']);
    const clean = () => clearInterval(scheduleNotificationCleanup(ctx.notifications, ctx.config, ctx.repository));
    clean();
    expect(row().deliveries.map((d) => d.status)).toEqual(['pending', 'pending']);
    vi.setSystemTime(START + GIVE_UP_MS);
    clean();
    expect(row().deliveries).toMatchObject([{ status: 'skipped', reason: 'channel_off' }, { status: 'pending' }]);
  });

  it('вебхук повернувся в .env: відкладене доходить без жодних дій', async () => {
    const ctx = await setup();
    const { destination } = ctx.group({ messenger: 'discord', address: 'Інженери' });
    const row = add(ctx, ctx.server('A', '01').id, 'x', [destination]);
    ctx.config.alertGroupWebhooks.splice(0);
    const worker = ctx.worker();
    worker.start();
    await vi.advanceTimersByTimeAsync(HOUR);
    expect([row().status, fetchMock.mock.calls.length]).toEqual(['pending', 0]);
    ctx.config.alertGroupWebhooks.push(WEBHOOKS[0]);
    await vi.advanceTimersByTimeAsync(5_000);
    await worker.stop();
    expect([row().status, sent().map(([to]) => to)]).toEqual(['delivered', ['engineers']]);
  });

  it.each([
    ['теги й адресу разом', false],
    ['спершу теги, потім адресу', true],
  ])('змінили %s: новий чат не отримує недоставленого поза новим відбором', async (_name, separately) => {
    const ctx = await setup();
    const [north, south] = [ctx.tags('01', 'Північ')[0], ctx.tags('02', 'Південь')[0]];
    const { id, destination } = ctx.group({ tagIds: [north, south], level: 'warnings' });
    const [a, b] = [ctx.server('A', '01'), ctx.server('B', '02')];
    const rows = [
      add(ctx, a.id, 'a', [destination]), add(ctx, b.id, 'b', [destination]), add(ctx, b.id, 'попередження', [destination], 'WARNING'),
    ];
    const scope = { tagIds: [south], level: 'errors' } as const;
    if (separately) {
      ctx.change(id, { ...scope, tagIds: [south] });
      expect(rows.map((row) => row().status)).toEqual(['pending', 'pending', 'pending']);
    }
    expect(ctx.change(id, { ...scope, tagIds: [south], address: '-200' })).toBeNull();
    expect(rows.map((row) => row().deliveries[0])).toMatchObject([
      { status: 'skipped', reason: 'channel_off', groupName: 'Інженери' }, { status: 'pending', reason: null }, { status: 'skipped', reason: 'channel_off' },
    ]);
    const worker = ctx.worker();
    worker.start();
    await vi.advanceTimersByTimeAsync(10_000);
    await worker.stop();
    expect(sent().map(([to, text]) => [to, text.split(': ')[1]])).toEqual([['-200', 'b']]);
  });

  it('спільний канал вимкнули: його чергу забирає група з тим самим чатом — лише свою частину, без дублів', async () => {
    const ctx = await setup();
    const [north] = ctx.tags('01', 'Північ');
    const heir = ctx.group({ address: '-1', tagIds: [north] });
    const other = ctx.group({ name: 'Інша', address: '-2' });
    const [a, b] = [ctx.server('A', '01'), ctx.server('B', '02')];
    const rows = [
      add(ctx, a.id, 'перше', ['telegram', other.destination]), add(ctx, a.id, 'друге', ['telegram']),
      add(ctx, b.id, 'чуже', ['telegram']), add(ctx, a.id, 'дрібне', ['telegram'], 'WARNING'),
    ];
    const worker = ctx.worker();
    // Вимикають, поки перше ще йде.
    fetchMock.mockImplementationOnce(async () => {
      ctx.channel('telegram', false);
      worker.tick();
      await new Promise((resolve) => setTimeout(resolve, 9_000));
      return reply(200);
    });
    const sending = worker.step('telegram');
    await vi.advanceTimersByTimeAsync(10_000);
    await sending;
    worker.start();
    await vi.advanceTimersByTimeAsync(2 * MINUTE);
    await worker.stop();
    expect(sent().filter(([to]) => to === '-1').map(([, text]) => text.split(': ')[1])).toEqual(['перше', 'друге']);
    expect(rows.map((row) => row().deliveries.map(({ channel, status }) => [channel, status]))).toEqual([
      [[heir.destination, 'delivered'], [other.destination, 'delivered']],
      [[heir.destination, 'delivered']],
      [['telegram', 'skipped']],
      [['telegram', 'skipped']],
    ]);
  });

  it('база не читається: процес живий, спільний канал у черзі, помилка раз на хвилину', async () => {
    const ctx = await setup();
    add(ctx, ctx.server('A', '01').id, 'x', ['telegram']);
    const groups = vi.spyOn(ctx.repository, 'listAlertGroups').mockImplementation(() => {
      throw new Error('disk I/O error');
    });
    const worker = ctx.worker();
    worker.start();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(vi.mocked(console.error).mock.calls.length).toBeLessThanOrEqual(2);
    groups.mockRestore();
    await vi.advanceTimersByTimeAsync(90_000);
    await worker.stop();
    expect(sent()).toHaveLength(1);
  });

  it('об’єднання тегів переносить відбір, тег групи не видаляється', async () => {
    const ctx = await setup();
    ctx.channel('telegram', false);
    const [north] = ctx.tags('01', 'Північ');
    const [south] = ctx.tags('02', 'Південь');
    ctx.group({ tagIds: [north, south] });
    ctx.group({ name: 'Лише північ', address: '-2', tagIds: [north] });
    ctx.server('A', '01');
    await ctx.check();
    const tag = ctx.institutions.getTag(north)!;
    expect(ctx.institutions.deleteTag(tag, ctx.admin.id, iso())).toEqual(['Інженери', 'Лише північ']);
    ctx.institutions.mergeTag(tag, ctx.institutions.getTag(south)!, ctx.admin.id, iso());
    expect(ctx.repository.listAlertGroups().map(({ tagIds }) => tagIds)).toEqual([[south], [south]]);
    expect(ctx.db.pragma('foreign_key_check')).toEqual([]);
    await ctx.check();
    expect(connection().sort()).toEqual(['-100 A офлайн', '-2 A офлайн']);
  });
});

describe('мало місця на диску', () => {
  it('з груп — лише тим, хто отримує все про всі сервери; спільний чат — раз', async () => {
    const ctx = await setup();
    const [north] = ctx.tags('01', 'Північ');
    ctx.group({ name: 'Усе', address: '-2', level: 'all' });
    ctx.group({ name: 'Той самий чат', address: '-1', level: 'all' });
    ctx.group({ name: 'Збої', address: '-3', level: 'warnings' });
    ctx.group({ name: 'Тег', address: '-4', level: 'all', tagIds: [north] });
    ctx.group({ name: 'Без зв’язку', address: '-5', level: 'all', connection: false });
    ctx.group({ name: 'Вимкнена', address: '-6', level: 'all', enabled: false });
    const check = createDiskSpaceCheck(ctx.repository, ctx.config, ctx.monitor, () => 0);
    await check();
    await check();
    expect(sent().map(([to]) => to)).toEqual(['-1', '-2']);
    ctx.channel('telegram', false);
    vi.advanceTimersByTime(25 * HOUR);
    await check();
    expect(sent().slice(2).map(([to]) => to)).toEqual(['-2', '-1']);
  });
});
