import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AlertTargets } from '../alertChannels.js';
import { NotificationStore } from '../notificationStore.js';
import { NotificationWorker } from '../notificationWorker.js';
import { addApprovedServer, buildTestApp, createTestUser } from '../testUtils.js';
import { NOTIFICATIONS_PER_10_MIN, NOTIFICATIONS_PER_DAY } from './notifications.js';

const PATH = '/api/v1/notifications';
const TARGETS: AlertTargets = {
  discord: { url: 'https://discord.test/hook' },
  slack: { url: 'https://slack.test/hook' },
  'discord-general': { url: 'https://general.test/hook' },
};
const body = (overrides: object = {}) => ({
  schemaVersion: 1,
  notificationId: randomUUID(),
  occurredAt: new Date().toISOString(),
  route: 'alerts',
  severity: 'ERROR',
  title: 'збій копії',
  text: 'Потрібна дія: перевірити',
  ...overrides,
});

const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
beforeEach(() => void vi.stubGlobal('fetch', fetchMock));
afterEach(() => {
  vi.unstubAllGlobals();
  fetchMock.mockClear();
});

function setup(alertTargets: AlertTargets = TARGETS) {
  const ctx = buildTestApp({ alertTargets });
  const store = new NotificationStore(ctx.db);
  const server = addApprovedServer(ctx.repository);
  const send = (payload: object, key = server.apiKey) => request(ctx.app).post(PATH).set('X-Api-Key', key).send(payload);
  const all = () => store.list({ limit: 200 }).notifications;
  const login = async (role: 'admin' | 'viewer') => {
    await createTestUser(ctx.repository, role, 'test-password', role);
    const agent = request.agent(ctx.app);
    await agent.post('/api/v1/auth/login').send({ username: role, password: 'test-password' });
    return agent;
  };
  return { ...ctx, store, server, send, all, login };
}

describe('прийом', () => {
  it('повтор ID, зокрема одночасний, не створює дубля й не міняє вмісту', async () => {
    const { send, all } = setup();
    const first = body();
    const results = await Promise.all([send(first), send(first), send({ ...first, notificationId: first.notificationId.toUpperCase() })]);
    expect(results.map((res) => res.status)).toEqual([202, 202, 202]);
    expect((await send({ ...first, title: 'інше' })).status).toBe(202);
    expect(all()).toHaveLength(1);
    expect(all()[0]).toMatchObject({ title: 'збій копії', status: 'pending' });
    expect(all()[0].deliveries.map((d) => d.channel)).toEqual(['discord', 'slack']);
  });

  it('повідомлення й рядки доставки — одна транзакція: збій не лишає половини, повтор проходить', async () => {
    const { db, send, all } = setup();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    db.exec(`CREATE TRIGGER broken BEFORE INSERT ON notification_deliveries WHEN NEW.channel = 'slack'
             BEGIN SELECT RAISE(FAIL, 'disk full'); END`);
    const payload = body();
    expect((await send(payload)).status).toBe(500);
    expect(all()).toEqual([]);
    db.exec('DROP TRIGGER broken');
    expect((await send(payload)).status).toBe(202);
    expect(all()[0].deliveries).toHaveLength(2);
    vi.restoreAllMocks();
  });

  it('стан видно лише власникові; однаковий ID у двох серверів — різні повідомлення', async () => {
    const { app, repository, send, all } = setup();
    const other = addApprovedServer(repository, 'SRV-02');
    const payload = body();
    await send(payload);
    const get = (key: string) => request(app).get(`${PATH}/${payload.notificationId}`).set('X-Api-Key', key);
    expect((await get(other.apiKey)).status).toBe(404);
    expect((await request(app).get(`${PATH}/x`).set('X-Api-Key', other.apiKey)).status).toBe(404);
    expect((await send(payload, other.apiKey)).status).toBe(202);
    expect(all()).toHaveLength(2);
    expect((await get(other.apiKey)).body.status).toBe('pending');
  });

  it('відкликаний ключ не діє; прийняте повідомлення — сигнал зв’язку з версією', async () => {
    const { repository, server, send } = setup();
    await send(body({ bravoVersion: '5.4.0' }));
    expect(repository.getServer(server.id)).toMatchObject({ bravo_version: '5.4.0' });
    expect(repository.getServer(server.id)!.last_seen_at).not.toBeNull();
    repository.revokeServer(server.id, new Date().toISOString());
    expect((await send(body())).status).toBe(401);
  });

  it('без ключа тіло не читається: 401, а не 400 чи 413', async () => {
    const { app } = setup();
    for (const payload of ['{', 'x'.repeat(100_000)]) {
      const res = await request(app).post(PATH).set('Content-Type', 'application/json').send(payload);
      expect(res.status).toBe(401);
    }
  });

  it('час із майбутнього стає часом отримання; текст зберігається очищеним', async () => {
    const { send, all } = setup();
    await send(body({ occurredAt: '2099-01-01T00:00:00Z', title: 'a\u202e\nb', text: 'x\u0000\r\ny' }));
    expect(Date.parse(all()[0].occurredAt)).toBeLessThanOrEqual(Date.now());
    expect(all()[0]).toMatchObject({ title: 'a b', text: 'x\ny' });
  });

  it('частота обмежена для ключа, а не для всіх', async () => {
    const { app, repository, server, send } = setup();
    const other = addApprovedServer(repository, 'SRV-02');
    const payload = body();
    for (let i = 0; i < NOTIFICATIONS_PER_10_MIN; i += 1) {
      expect((await send(payload)).status).toBe(202);
    }
    const res = await send(payload);
    expect([res.status, res.body]).toEqual([429, { error: 'too_many_requests' }]);
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    expect((await send(payload, other.apiKey)).status).toBe(202);
    const events = await request(app).post('/api/v1/heartbeat').set('X-Api-Key', server.apiKey).send({});
    expect(events.status).toBe(202);
  });
});

it('відхилене 10-хвилинною межею не витрачає добової квоти', async () => {
  const { send } = setup();
  const start = Date.now();
  vi.useFakeTimers({ now: start, toFake: ['Date'] });
  const payload = body();
  try {
    for (let i = 0; i < NOTIFICATIONS_PER_DAY + 5; i += 1) await send(payload);
    vi.setSystemTime(start + 11 * 60_000);
    expect((await send(payload)).status).toBe(202);
  } finally {
    vi.useRealTimers();
  }
});

it('події й heartbeat не створюють повідомлень', async () => {
  const { app, db, store, repository, config, monitor, server } = setup();
  for (const severity of ['SUCCESS', 'WARNING', 'ERROR', 'CRITICAL']) {
    for (const category of ['backup', 'maintenance', 'health', 'restore']) {
      const res = await request(app)
        .post('/api/v1/events')
        .set('X-Api-Key', server.apiKey)
        .send({ category, severity, payload: { message: 'm' }, eventId: randomUUID() });
      expect(res.status).toBe(202);
    }
  }
  await request(app).post('/api/v1/heartbeat').set('X-Api-Key', server.apiKey).send({});
  expect(db.prepare('SELECT COUNT(*) AS n FROM notifications').get()).toEqual({ n: 0 });
  await new NotificationWorker(store, repository, config, monitor).step('discord');
  expect(fetchMock).not.toHaveBeenCalled();
});

describe('GET /admin/notifications', () => {
  const ADMIN = '/api/v1/admin/notifications';

  it('сторінки, відбір за сервером і станом; доступно й viewer', async () => {
    const { app, repository, db, send, login } = setup();
    const other = addApprovedServer(repository, 'SRV-02');
    for (let i = 0; i < 5; i += 1) await send(body({ title: `t${i}` }));
    await send(body({ title: 'чуже' }), other.apiKey);
    db.exec("UPDATE notification_deliveries SET status = 'failed', reason = 'network' WHERE notification_id = 2");
    const viewer = await login('viewer');
    const get = async (query: string) => (await viewer.get(`${ADMIN}${query}`)).body;
    const title = (page: { notifications: Array<{ title: string }> }) => page.notifications.map((n) => n.title);

    const first = await get('?limit=4');
    expect(title(first)).toEqual(['чуже', 't4', 't3', 't2']);
    const second = await get(`?limit=4&before=${first.nextBefore}`);
    expect([title(second), second.nextBefore]).toEqual([['t1', 't0'], null]);
    expect(title(await get(`?serverId=${other.id}`))).toEqual(['чуже']);
    const failed = await get('?status=failed');
    expect(failed.notifications).toHaveLength(1);
    expect(failed.notifications[0]).toMatchObject({
      title: 't1', hostname: 'SRV-01', institutionName: null, institutionCode: '00000000', test: false, status: 'failed',
      deliveries: [{ channel: 'discord', status: 'failed', reason: 'network' }, { channel: 'slack', status: 'failed' }],
    });
    expect((await viewer.get(`${ADMIN}?limit=201`)).status).toBe(400);
    expect((await request(app).get(ADMIN)).status).toBe(401);
  });
});

describe('канали general на сторінці «Сповіщення»', () => {
  it('видно окремо, вмикаються й перевіряються так само; адрес немає', async () => {
    const { login, repository } = setup();
    const admin = await login('admin');
    const res = await admin.get('/api/v1/admin/alert-channels');
    expect(res.body.channels).toHaveLength(5);
    expect(res.body.generalChannels).toMatchObject([
      { channel: 'discord-general', configured: true, enabled: true },
      { channel: 'slack-general', configured: false, enabled: true },
    ]);
    expect(res.text).not.toContain('general.test');
    expect((await admin.post('/api/v1/admin/alert-channels/discord-general/test')).body).toEqual({ delivered: true });
    expect(fetchMock).toHaveBeenCalledWith('https://general.test/hook', expect.anything());
    expect((await admin.put('/api/v1/admin/alert-channels/slack-general').send({ enabled: true })).status).toBe(409);
    await admin.put('/api/v1/admin/alert-channels/discord-general').send({ enabled: false });
    expect(repository.isAlertChannelEnabled('discord-general')).toBe(false);
    expect(repository.isAlertChannelEnabled('discord')).toBe(true);
  });
});
