import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AlertTargets } from '../alertChannels.js';
import type { AlertGroupInput } from '../schemas.js';
import { addApprovedServer, buildTestApp, createTestUser } from '../testUtils.js';

const PATH = '/api/v1/admin/alert-groups';
const BOT_TOKEN = `1:${'x'.repeat(30)}`;
const SECRET = 'top-secret-part';
const TARGETS: AlertTargets = {
  telegram: { botToken: BOT_TOKEN, chatId: '-1' },
  discord: { url: `https://discord.test/${SECRET}/shared` },
};
const INPUT: AlertGroupInput = {
  name: 'Інженери', enabled: true, messenger: 'telegram', address: '-1001234567890', level: 'errors', connection: true, tagIds: null,
};
const HOOK = { messenger: 'discord', address: 'Чергові' } as const;

const fetchMock = vi.fn(async (_url: string, _init: { body: string }) => new Response(null, { status: 204 }));
beforeEach(() => void vi.stubGlobal('fetch', fetchMock));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => new Response(null, { status: 204 }));
});

async function setup(alertTargets: AlertTargets = TARGETS) {
  const ctx = buildTestApp({
    alertTargets,
    alertGroupWebhooks: [
      { messenger: 'discord', name: 'Чергові', url: `https://discord.test/${SECRET}/duty` },
      { messenger: 'discord', name: 'Спільний', url: `https://discord.test/${SECRET}/shared` },
    ],
  });
  const login = async (role: 'admin' | 'viewer') => {
    await createTestUser(ctx.repository, role, 'test-password', role);
    const agent = request.agent(ctx.app);
    await agent.post('/api/v1/auth/login').send({ username: role, password: 'test-password' });
    return agent;
  };
  const admin = await login('admin');
  const create = async (overrides: object = {}) => {
    const res = await admin.post(PATH).send({ ...INPUT, ...overrides });
    expect(res.status).toBe(201);
    return res.body.groups.at(-1) as { id: string };
  };
  // Як екран: зміна зі щойно прочитаним updatedAt.
  const put = async (id: string, overrides: object = {}) => {
    const group = (await admin.get(PATH)).body.groups.find((g: { id: string }) => g.id === id);
    return admin.put(`${PATH}/${id}`).send({ ...INPUT, updatedAt: group?.updatedAt ?? 'x', ...overrides });
  };
  const audit = () => ctx.db.prepare("SELECT action, reason FROM admin_actions WHERE action LIKE 'alert_group_%' ORDER BY id").all();
  return { ...ctx, login, admin, create, put, audit };
}

describe('групи сповіщень: права', () => {
  it('лише admin зі свого Origin; без сесії — 401', async () => {
    const { app, login, admin, create, audit } = await setup();
    const { id } = await create();
    const viewer = await login('viewer');
    const calls = [
      ['get', PATH], ['post', PATH], ['put', `${PATH}/${id}`], ['delete', `${PATH}/${id}`], ['post', `${PATH}/${id}/test`],
    ] as const;
    for (const [method, path] of calls) {
      expect((await request(app)[method](path).send(INPUT)).status).toBe(401);
      expect((await viewer[method](path).send(INPUT)).status).toBe(403);
      if (method !== 'get') {
        expect((await admin[method](path).set('Origin', 'https://evil.test').send(INPUT)).status).toBe(403);
      }
    }
    expect(audit()).toHaveLength(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('групи сповіщень: створення й зміни', () => {
  it('повна форма відповіді; кількість серверів, теги, сусідній спільний канал', async () => {
    const { repository, admin, create } = await setup();
    const servers = [addApprovedServer(repository, 'SRV-01'), addApprovedServer(repository, 'SRV-02')];
    await admin.put('/api/v1/admin/institutions/00000000/tags').send({ names: ['Північ', 'Порожній'] });
    const { tags } = (await admin.get('/api/v1/admin/tags')).body;
    const [north, empty] = ['Північ', 'Порожній'].map((name) => tags.find((t: { name: string }) => t.name === name).id);
    await admin.put('/api/v1/admin/institutions/00000000/tags').send({ names: ['Північ'] });
    await create();
    await create({ ...HOOK, name: 'Порожня', tagIds: [empty], level: 'all' });
    await create({ messenger: 'discord', address: 'Спільний', name: 'Спільна', tagIds: [north, north.toUpperCase()] });
    const { body } = await admin.get(PATH);
    expect(body).toEqual({
      groups: [
        {
          ...INPUT, id: expect.any(String), configured: true, sharedChannel: null, serverCount: servers.length,
          updatedAt: expect.stringMatching(/Z$/), updatedBy: 'admin', lastSuccessAt: null, lastFailure: null,
        },
        expect.objectContaining({ name: 'Порожня', address: 'Чергові', tagIds: [empty], serverCount: 0, level: 'all' }),
        expect.objectContaining({ name: 'Спільна', tagIds: [north], serverCount: 2, sharedChannel: 'discord' }),
      ],
      available: { telegram: true, webhooks: [{ messenger: 'discord', name: 'Чергові' }, { messenger: 'discord', name: 'Спільний' }] },
      uncoveredServerIds: [],
    });
  });

  it.each([
    ['без поля', { level: undefined }],
    ['особистий чат', { address: '1001' }],
    ['нуль попереду', { address: '-0100' }],
    ['задовгий chat_id', { address: `-${'1'.repeat(20)}` }],
    ['адреса замість назви', { messenger: 'discord', address: `https://discord.test/${SECRET}` }],
    ['невідомий месенджер', { messenger: 'signal' }],
    ['порожній перелік тегів', { tagIds: [] }],
    ['понад 50 тегів', { tagIds: Array(51).fill('44444444-4444-4444-8444-444444444444') }],
    ['задовга назва', { name: 'я'.repeat(61) }],
    ['порожня назва', { name: ' \u200B ' }],
  ])('400: %s; надісланого у відповіді немає', async (_name, overrides) => {
    const { admin } = await setup();
    const res = await admin.post(PATH).send({ ...INPUT, ...overrides });
    expect([res.status, res.body.error]).toEqual([400, 'invalid_request']);
    expect(res.text).not.toContain(SECRET);
  });

  it('409: назва, адреса, невідомий тег, не налаштовано, межа 20; 404 — невідома група', async () => {
    const { admin, create, config, put: send } = await setup();
    const first = await create();
    const second = await create({ ...HOOK, name: 'Чергові' });
    const post = async (overrides: object) => {
      const res = await admin.post(PATH).send({ ...INPUT, name: 'Нова', address: '-5', ...overrides });
      return [res.status, res.body];
    };
    expect(await post({ name: ' інженери ' })).toEqual([409, { error: 'name_taken' }]);
    expect(await post({ address: INPUT.address })).toEqual([409, { error: 'address_taken' }]);
    expect(await post({ tagIds: ['44444444-4444-4444-8444-444444444444'] })).toEqual([409, { error: 'unknown_tag' }]);
    expect(await post({ messenger: 'slack', address: 'Немає' })).toEqual([409, { error: 'not_configured' }]);
    const put = async (id: string, overrides: object) => (await send(id, overrides)).body;
    expect(await put(second.id, { name: 'Чергові' })).toEqual({ error: 'address_taken' });
    expect(await put(second.id, { ...HOOK })).toEqual({ error: 'name_taken' });
    expect(await put('нема', {})).toEqual({ error: 'not_found' });
    expect((await admin.delete(`${PATH}/нема`)).status).toBe(404);
    expect((await admin.post(`${PATH}/нема/test`)).status).toBe(404);

    // Зламану групу можна вимкнути, перейменувати й видалити, але не перевірити.
    config.alertGroupWebhooks.shift();
    expect((await admin.post(`${PATH}/${second.id}/test`)).body).toEqual({ error: 'not_configured' });
    const off = await put(second.id, { ...HOOK, name: 'Зламана', enabled: false });
    expect(off.groups[1]).toMatchObject({ name: 'Зламана', enabled: false, configured: false });
    for (let i = 0; i < 18; i += 1) await create({ name: `Г${i}`, address: `-9${i}` });
    expect(await post({})).toEqual([409, { error: 'group_limit' }]);
    const left = await admin.delete(`${PATH}/${first.id}`);
    expect([left.status, left.body.groups.length]).toEqual([200, 19]);
    expect((await post({}))[0]).toBe(201);
  });

  it('журнал дій — в одній транзакції зі зміною: що змінено, без адреси', async () => {
    const { db, admin, create, put, audit } = await setup();
    const { id } = await create();
    await put(id);
    await put(id, { name: 'Чергові', address: '-777', level: 'all', enabled: false, connection: false });
    db.exec("CREATE TRIGGER broken BEFORE INSERT ON admin_actions BEGIN SELECT RAISE(FAIL, 'disk full'); END");
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect((await admin.delete(`${PATH}/${id}`)).status).toBe(500);
    db.exec('DROP TRIGGER broken');
    expect((await admin.get(PATH)).body.groups).toHaveLength(1);
    await admin.delete(`${PATH}/${id}`);
    expect(audit()).toEqual([
      { action: 'alert_group_create', reason: 'Інженери' },
      { action: 'alert_group_update', reason: "Інженери → Чергові: вимкнено, адреса, рівень, зв'язок" },
      { action: 'alert_group_delete', reason: 'Чергові' },
    ]);
  });

  it('зміна зі старого знімка: 409 changed, нічого не змінено; без updatedAt — 400', async () => {
    const { admin, create, put, audit, db } = await setup();
    const { id } = await create();
    const snapshot = () => db.prepare('SELECT * FROM alert_groups').all();
    const read = async () => (await admin.get(PATH)).body.groups[0].updatedAt as string;
    const old = await read();
    // Годинник стоїть: зміни в ту саму мілісекунду теж розрізняються.
    vi.useFakeTimers({ now: Date.parse(old), toFake: ['Date'] });
    try {
      const seen = [old];
      for (const level of ['all', 'warnings', 'errors']) {
        expect((await put(id, { level })).status).toBe(200);
        seen.push(await read());
      }
      expect([...new Set(seen)].sort()).toEqual(seen);
    } finally {
      vi.useRealTimers();
    }
    const before = [snapshot(), audit()];
    for (const updatedAt of [old, '2020-01-01T00:00:00.000Z']) {
      const res = await put(id, { updatedAt, enabled: false, address: '-777', name: 'Чужа' });
      expect([res.status, res.body]).toEqual([409, { error: 'changed' }]);
    }
    expect((await put(id, { updatedAt: undefined })).status).toBe(400);
    // Збереження без змін часу не рухає.
    expect((await put(id)).status).toBe(200);
    expect([snapshot(), audit()]).toEqual(before);
  });

  it('об’єднання тегів — теж зміна групи: старий знімок відхилено', async () => {
    const { repository, admin, create, put } = await setup();
    addApprovedServer(repository);
    const { tags } = (await admin.put('/api/v1/admin/institutions/00000000/tags').send({ names: ['А', 'Б'] })).body;
    const { id } = await create({ tagIds: [tags[0].id] });
    const [{ updatedAt }] = (await admin.get(PATH)).body.groups;
    await admin.post(`/api/v1/admin/tags/${tags[0].id}/merge`).send({ into: tags[1].id });
    expect((await put(id, { updatedAt, tagIds: [tags[1].id] })).body).toEqual({ error: 'changed' });
  });

  it('тег групи не видаляється: 409 із назвами', async () => {
    const { repository, admin, create } = await setup();
    addApprovedServer(repository);
    const { tags } = (await admin.put('/api/v1/admin/institutions/00000000/tags').send({ names: ['Північ'] })).body;
    const { id } = await create({ tagIds: [tags[0].id] });
    const res = await admin.delete(`/api/v1/admin/tags/${tags[0].id}`);
    expect([res.status, res.body]).toEqual([409, { error: 'tag_in_use', groups: ['Інженери'] }]);
    await admin.delete(`${PATH}/${id}`);
    expect((await admin.delete(`/api/v1/admin/tags/${tags[0].id}`)).status).toBe(204);
  });
});

it('uncoveredServerIds: про кого не дізнається ніхто', async () => {
  const { repository, db, config, admin, create, put } = await setup();
  const user = repository.getUserByUsername('admin')!;
  const [north, other] = [addApprovedServer(repository, 'SRV-01').id, addApprovedServer(repository, 'SRV-02').id];
  repository.revokeServer(addApprovedServer(repository, 'SRV-03').id, new Date().toISOString());
  db.prepare("UPDATE servers SET institution_code = '01' WHERE id = ?").run(north);
  const { tags } = (await admin.put('/api/v1/admin/institutions/01/tags').send({ names: ['Північ'] })).body;
  const uncovered = async () => (await admin.get(PATH)).body.uncoveredServerIds.sort();
  expect(await uncovered()).toEqual([]);
  for (const channel of ['telegram', 'discord'] as const) repository.setAlertChannelEnabled(channel, false, user.id, new Date().toISOString());
  expect(await uncovered()).toEqual([north, other].sort());
  const { id } = await create({ ...HOOK, tagIds: [tags[0].id] });
  expect(await uncovered()).toEqual([other]);
  const input = { ...HOOK, tagIds: null };
  await put(id, input);
  expect(await uncovered()).toEqual([]);
  await put(id, { ...input, connection: false });
  expect(await uncovered()).toHaveLength(2);
  await put(id, input);
  config.alertGroupWebhooks.shift();
  expect(await uncovered()).toHaveLength(2);
});

describe('перевірне повідомлення', () => {
  it('іде й у вимкнену групу; назва не стає розміткою; відмова — 200 із причиною; в аудит не пишеться', async () => {
    const { admin, create, audit } = await setup();
    const { id } = await create({ ...HOOK, name: '*[x](https://evil.test) @everyone', enabled: false });
    expect((await admin.post(`${PATH}/${id}/test`)).body).toEqual({ delivered: true });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`https://discord.test/${SECRET}/duty`);
    expect(JSON.parse(init.body).content).toBe(
      '🔔 Перевірне повідомлення BRAVO Монітор.\nГрупа: \\*\\[x\\]\\(https\\:\u200B//evil.\u200Btest\\) @\u200Beveryone',
    );
    fetchMock.mockImplementation(async () => new Response(SECRET, { status: 403 }));
    expect((await admin.post(`${PATH}/${id}/test`)).body).toEqual({ delivered: false, reason: 'rejected', status: 403 });
    expect((await admin.get(PATH)).body.groups[0]).toMatchObject({ lastSuccessAt: expect.any(String), lastFailure: { reason: 'rejected', status: 403 } });
    expect(audit()).toHaveLength(1);
  });

  it('адрес вебхуків і токена немає у відповідях, журналі й базі', async () => {
    const { db, admin, create } = await setup();
    const log = (['log', 'warn', 'error'] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => undefined));
    const group = await create();
    const hook = await create({ ...HOOK, name: 'Вебхук' });
    fetchMock.mockImplementation(async (url) => Promise.reject(new Error(url)));
    const answers = [
      await admin.post(`${PATH}/${group.id}/test`),
      await admin.post(`${PATH}/${hook.id}/test`),
      await admin.get(PATH),
      await admin.get('/api/v1/admin/notifications'),
    ].map(({ text }) => text);
    expect(answers[0]).toContain('network');
    const leaked = [...answers, JSON.stringify(log.map(({ mock }) => mock.calls)), db.serialize().toString('utf-8')].filter(
      (text) => text.includes(SECRET) || text.includes(BOT_TOKEN),
    );
    expect(leaked).toEqual([]);
  });
});
