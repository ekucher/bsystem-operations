import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sendAlert, type AlertTargets } from './alertChannels.js';
import type { Db } from './db.js';
import { computeOfflineTransitions, runOfflineCheck, scheduleOfflineMonitor } from './offlineMonitor.js';
import type { OperationsRepository } from './repository.js';
import { buildTestApp, createTestUser } from './testUtils.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = Date.parse('2026-12-25T10:00:00Z');
const DISCORD = { discord: { url: 'https://discord.test/hook' } };
const SLACK = { slack: { url: 'https://slack.test/hook' } };

type Fetch = (url: string, init: { body: string; signal: AbortSignal }) => Promise<Response>;
let fetchMock: ReturnType<typeof vi.fn<Fetch>>;

beforeEach(() => {
  vi.useFakeTimers({ now: START });
  fetchMock = vi.fn<Fetch>(async () => new Response('{}', { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const iso = (ms: number) => new Date(ms).toISOString();
const texts = (host = '') =>
  fetchMock.mock.calls
    .filter(([url]) => url.includes(host))
    .map(([, init]) => {
      const body = JSON.parse(init.body);
      const card = () => body.attachments[0].content.body.map((block: { text: string }) => block.text).join('\n');
      return String(body.content ?? body.text ?? card());
    });

function addServer(repository: OperationsRepository, hostname: string, silentMs: number): string {
  const id = randomUUID();
  const at = iso(Date.now() - silentMs);
  repository.upsertPendingServer({ id, institutionCode: '00000000', productType: 'LIMS', hostname, claim: 'c', now: at });
  repository.approveServer(id, at);
  repository.touchHeartbeat(id, at);
  return id;
}

const hang: Fetch = (_url, init) =>
  new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));

function setup(alertTargets: AlertTargets = DISCORD) {
  const built = buildTestApp({ alertTargets });
  const timers: NodeJS.Timeout[] = [];
  return {
    ...built,
    check: () => runOfflineCheck(built.repository, built.config, new Date(), built.monitor),
    start: () => timers.push(scheduleOfflineMonitor(built.repository, built.config, built.monitor)),
    stop: () => timers.splice(0).forEach((timer) => clearInterval(timer)),
  };
}

const diskFull = (db: Db) =>
  db.exec("CREATE TRIGGER disk_full BEFORE INSERT ON offline_alerts BEGIN SELECT RAISE(FAIL, 'database or disk is full'); END");
const diskFreed = (db: Db) => db.exec('DROP TRIGGER disk_full');

describe('стан доставки каналу', () => {
  const PATH = '/api/v1/admin/alert-channels';

  it('показує останній успіх і останню помилку монітора та перевірної кнопки', async () => {
    const { app, repository, check } = setup(SLACK);
    vi.useRealTimers();
    await createTestUser(repository, 'admin', 'test-password', 'admin');
    const agent = request.agent(app);
    await agent.post('/api/v1/auth/login').send({ username: 'admin', password: 'test-password' });
    const slack = async () => (await agent.get(PATH)).body.channels[2];
    expect(await slack()).toMatchObject({ lastSuccessAt: null, lastFailure: null });

    addServer(repository, 'A', 3 * HOUR);
    fetchMock.mockImplementation(async () => new Response('secret-body', { status: 403 }));
    await check();
    const failed = await slack();
    expect(failed).toMatchObject({ lastSuccessAt: null, lastFailure: { reason: 'rejected', status: 403 } });
    expect(Date.now() - Date.parse(failed.lastFailure.at)).toBeLessThan(5_000);
    expect(JSON.stringify(failed)).not.toMatch(/secret-body|slack\.test/);

    fetchMock.mockImplementation(async () => new Response('ok', { status: 200 }));
    await agent.post(`${PATH}/slack/test`);
    const restored = await slack();
    expect(Date.parse(restored.lastSuccessAt)).toBeGreaterThanOrEqual(Date.parse(failed.lastFailure.at));
    expect(restored.lastFailure).toEqual(failed.lastFailure);
  });
});

describe('база не приймає запис', () => {
  it('сповіщення не надсилаються, доки базу не полагоджено, а потім — рівно раз', async () => {
    const { db, repository, check } = setup({ ...DISCORD, ...SLACK });
    addServer(repository, 'A', 3 * HOUR);
    diskFull(db);
    await check();
    await check();
    expect(fetchMock).not.toHaveBeenCalled();
    diskFreed(db);
    await check();
    await check();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('без запису не надсилається й «знову онлайн»', async () => {
    const { db, repository, check } = setup();
    const id = addServer(repository, 'A', MINUTE);
    repository.markOfflineAlerted('discord', id, iso(START - 10 * MINUTE));
    // Блокує лише вставку: видалення мітки після «знову онлайн» вдалося б.
    diskFull(db);
    await check();
    expect(fetchMock).not.toHaveBeenCalled();
    diskFreed(db);
    await check();
    expect(texts()).toHaveLength(1);
  });

  it('/ready = 503, запис перевіряється не частіше ніж раз на хвилину', async () => {
    const { app, db } = setup();
    vi.useRealTimers();
    vi.useFakeTimers({ now: START, toFake: ['Date', 'performance'] });
    const changes = () => db.prepare('SELECT total_changes() AS n').get();
    expect((await request(app).get('/ready')).status).toBe(200);
    const before = changes();
    for (let i = 0; i < 5; i += 1) await request(app).get('/ready');
    expect(changes()).toEqual(before);

    db.pragma('query_only = ON');
    vi.advanceTimersByTime(MINUTE);
    const res = await request(app).get('/ready');
    expect([res.status, res.body.reason]).toEqual([503, 'database not writable']);

    db.pragma('query_only = OFF');
    vi.advanceTimersByTime(MINUTE);
    expect((await request(app).get('/ready')).status).toBe(200);
    expect(db.prepare('SELECT COUNT(*) AS n FROM offline_alerts').get()).toEqual({ n: 0 });
  });

  it('поки база не приймала сигналів, серверам дають час озватися', async () => {
    const { db, repository, start, stop } = setup();
    const id = addServer(repository, 'A', MINUTE);
    repository.saveMonitorCheck(iso(START));
    start();
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    diskFull(db);
    await vi.advanceTimersByTimeAsync(3 * HOUR);
    diskFreed(db);
    await vi.advanceTimersByTimeAsync(20 * MINUTE);
    repository.touchHeartbeat(id, iso(Date.now()));
    await vi.advanceTimersByTimeAsync(HOUR);
    stop();
    expect(texts()).toEqual([]);
  });
});

describe('старт після простою', () => {
  // Робота до зупинки: перевірка збереглася разом із базою.
  async function ranUntilNow(s: ReturnType<typeof setup>) {
    s.repository.saveMonitorCheck(iso(Date.now()));
    s.start();
    await vi.advanceTimersByTimeAsync(0);
    s.stop();
  }

  it('після довгого простою живі сервери не оголошуються офлайн, мертвий — так', async () => {
    const s = setup();
    const alive = addServer(s.repository, 'ALIVE', 10 * MINUTE);
    addServer(s.repository, 'DEAD', 10 * MINUTE);
    await ranUntilNow(s);
    vi.setSystemTime(START + 3 * HOUR);
    s.start();
    await vi.advanceTimersByTimeAsync(29 * MINUTE);
    s.repository.touchHeartbeat(alive, iso(Date.now()));
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(texts()).toEqual([]);
    await vi.advanceTimersByTimeAsync(11 * MINUTE);
    s.stop();
    expect(texts()).toHaveLength(1);
    expect(texts()[0]).toContain('DEAD');
  });

  it('часті перезапуски не відкладають тривогу назавжди', async () => {
    const s = setup();
    addServer(s.repository, 'A', 10 * MINUTE);
    await ranUntilNow(s);
    vi.setSystemTime(START + 3 * HOUR);
    for (let i = 0; i < 9; i += 1) {
      s.start();
      await vi.advanceTimersByTimeAsync(20 * MINUTE);
      s.stop();
    }
    expect(texts()).toHaveLength(1);
  });

  it('періодична неможливість запису не відкладає тривогу назавжди', async () => {
    const s = setup();
    addServer(s.repository, 'A', 10 * MINUTE);
    await ranUntilNow(s);
    vi.setSystemTime(START + 3 * HOUR);
    s.start();
    for (let i = 0; i < 8; i += 1) {
      await vi.advanceTimersByTimeAsync(9 * MINUTE);
      diskFull(s.db);
      await vi.advanceTimersByTimeAsync(20 * MINUTE);
      diskFreed(s.db);
    }
    s.stop();
    expect(texts()).toHaveLength(1);
  });

  it('новий довгий простій під час очікування починає його спочатку', async () => {
    const s = setup();
    addServer(s.repository, 'A', 10 * MINUTE);
    await ranUntilNow(s);
    vi.setSystemTime(START + 3 * HOUR);
    s.start();
    await vi.advanceTimersByTimeAsync(35 * MINUTE);
    s.stop();
    vi.setSystemTime(Date.now() + 2 * HOUR);
    s.start();
    await vi.advanceTimersByTimeAsync(39 * MINUTE);
    expect(texts()).toEqual([]);
    await vi.advanceTimersByTimeAsync(MINUTE);
    s.stop();
    expect(texts()).toHaveLength(1);
  });

  // Heartbeat кожні 30 хв: останній почуто за 31 хв до простою. Наступні —
  // на 1, 31, 61 і 92-й хвилині від його початку; ті, що припали на
  // простій, загубилися.
  it.each([30, 41, 60, 65, 75, 80])('простій %i хв не дає хибного «офлайн» живому серверу', async (gap) => {
    const s = setup();
    const id = addServer(s.repository, 'A', 31 * MINUTE);
    await ranUntilNow(s);
    vi.setSystemTime(START + gap * MINUTE);
    s.start();
    const heard = [31, 61, 92].find((minute) => minute > gap)!;
    await vi.advanceTimersByTimeAsync((heard - gap) * MINUTE);
    s.repository.touchHeartbeat(id, iso(Date.now()));
    await vi.advanceTimersByTimeAsync(20 * MINUTE);
    s.stop();
    expect(texts()).toEqual([]);
  });

  it.each([
    [40, 1],
    [41, 0],
  ])('межа короткої перерви: після %i хв одразу надсилається сповіщень — %i', async (gap, count) => {
    const s = setup();
    addServer(s.repository, 'A', 110 * MINUTE);
    await ranUntilNow(s);
    vi.setSystemTime(START + gap * MINUTE);
    s.start();
    await vi.advanceTimersByTimeAsync(0);
    s.stop();
    expect(texts()).toHaveLength(count);
  });

  it('перезапуск під час очікування не скорочує його', async () => {
    const s = setup();
    addServer(s.repository, 'A', 10 * MINUTE);
    await ranUntilNow(s);
    vi.setSystemTime(START + 3 * HOUR);
    s.start();
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    s.stop();
    s.start();
    await vi.advanceTimersByTimeAsync(29 * MINUTE);
    expect(texts()).toEqual([]);
    await vi.advanceTimersByTimeAsync(MINUTE);
    s.stop();
    expect(texts()).toHaveLength(1);
  });

  it('короткий перезапуск справжньої тривоги не відкладає', async () => {
    const s = setup();
    addServer(s.repository, 'A', 115 * MINUTE);
    await ranUntilNow(s);
    vi.setSystemTime(START + 4 * MINUTE);
    s.start();
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    s.stop();
    expect(texts()).toHaveLength(1);
  });

  it('призупинена машина: очікування починається й без перезапуску процесу', async () => {
    const s = setup();
    const id = addServer(s.repository, 'A', MINUTE);
    s.repository.saveMonitorCheck(iso(START));
    s.start();
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    vi.setSystemTime(Date.now() + 3 * HOUR);
    await vi.advanceTimersByTimeAsync(20 * MINUTE);
    s.repository.touchHeartbeat(id, iso(Date.now()));
    await vi.advanceTimersByTimeAsync(HOUR);
    s.stop();
    expect(texts()).toEqual([]);
  });

  it('стрибок годинника вперед і назад не лишає очікування назавжди', async () => {
    const s = setup();
    addServer(s.repository, 'A', MINUTE);
    s.repository.saveMonitorCheck(iso(START));
    s.start();
    vi.setSystemTime(START + 30 * 24 * HOUR);
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    vi.setSystemTime(START + 3 * HOUR);
    await vi.advanceTimersByTimeAsync(50 * MINUTE);
    s.stop();
    expect(texts()).toHaveLength(1);
  });
});

describe('черги каналів', () => {
  it('завислий месенджер не затримує справний і не довбається далі', async () => {
    const s = setup({ ...DISCORD, ...SLACK });
    for (let i = 0; i < 50; i += 1) addServer(s.repository, `OLD-${i}`, 3 * HOUR);
    addServer(s.repository, 'NEW', 118 * MINUTE);
    s.repository.saveMonitorCheck(iso(START));
    const at: number[] = [];
    fetchMock.mockImplementation(async (url, init) => {
      if (url.includes('slack')) return hang(url, init);
      if (init.body.includes('NEW')) at.push((Date.now() - START) / MINUTE);
      return new Response(null, { status: 204 });
    });
    s.start();
    await vi.advanceTimersByTimeAsync(4 * MINUTE);
    expect(texts('slack')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(6 * MINUTE);
    s.stop();
    expect(at).toEqual([5]);
  });

  it('повільна черга одного каналу не пропускає тик решти', async () => {
    const s = setup({ ...DISCORD, ...SLACK });
    for (let i = 0; i < 50; i += 1) addServer(s.repository, `OLD-${i}`, 3 * HOUR);
    addServer(s.repository, 'NEW', 118 * MINUTE);
    s.repository.saveMonitorCheck(iso(START));
    // Slack відповідає, але по 9 с: черга триває 7,5 хв.
    fetchMock.mockImplementation(async (url) => {
      if (url.includes('slack')) await new Promise((resolve) => setTimeout(resolve, 9_000));
      return new Response(null, { status: 200 });
    });
    s.start();
    await vi.advanceTimersByTimeAsync(5 * MINUTE + 1_000);
    expect(texts('discord').some((text) => text.includes('NEW'))).toBe(true);
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    s.stop();
    expect(texts('slack').filter((text) => text.includes('OLD-0'))).toHaveLength(1);
  });

  it('відмова за одним сервером решти черги не зупиняє', async () => {
    const { repository, check } = setup();
    addServer(repository, 'A', 3 * HOUR);
    addServer(repository, 'B', 3 * HOUR);
    fetchMock.mockImplementationOnce(async () => new Response(null, { status: 400 }));
    await check();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('вимкнення зупиняє вже запущену чергу', async () => {
    const { repository, check } = setup();
    const admin = await createTestUser(repository, 'admin', 'test-password', 'admin');
    for (let i = 0; i < 3; i += 1) addServer(repository, `S-${i}`, 3 * HOUR);
    fetchMock.mockImplementationOnce(async () => {
      repository.setAlertChannelEnabled('discord', false, admin.id, iso(Date.now()));
      return new Response(null, { status: 204 });
    });
    await check();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('мітка епізоду в майбутньому', () => {
  it('не глушить сервер', async () => {
    const { repository, check } = setup();
    const id = addServer(repository, 'A', 3 * HOUR);
    repository.markOfflineAlerted('discord', id, iso(START + 30 * 24 * HOUR));
    await check();
    await check();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(repository.listOfflineAlerts('discord').get(id)).toBe(iso(START));
  });

  it('прибирається, щоб згодом не дати хибного «знову онлайн»', async () => {
    const { repository, config, check } = setup();
    const id = addServer(repository, 'A', MINUTE);
    const future = new Map([[id, iso(START + HOUR)]]);
    expect(computeOfflineTransitions(repository.listServers(), future, new Date(), config)).toEqual([]);
    repository.markOfflineAlerted('discord', id, future.get(id)!);
    await check();
    vi.setSystemTime(START + 2 * HOUR);
    repository.touchHeartbeat(id, iso(Date.now()));
    await check();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('назва сервера не стає розміткою', () => {
  const HOST = '[Увійти](https://evil.test) *x*\n# y';

  it.each([
    ['discord', DISCORD, '**⚠️ 0\\_1 · \\[Увійти\\]\\(https\\:\u200B//evil.\u200Btest\\) \\*x\\* \\# y'],
    ['teams', { teams: { url: 'https://teams.test/hook' } }, '⚠️ 0\\_1 · \\[Увійти\\]\\(https\\:\u200B//evil.\u200Btest\\) \\*x\\* \\# y'],
    ['telegram', { telegram: { botToken: 't', chatId: '1' } }, '⚠️ 0_1 · [Увійти](https:\u200B//evil.\u200Btest) *x* # y'],
  ] as const)('%s', async (_channel, targets, expected) => {
    const { db, repository, check } = setup(targets);
    addServer(repository, HOST, 3 * HOUR);
    db.exec("UPDATE servers SET institution_code = '0_1'");
    await check();
    expect(texts()[0]).toContain(`${expected}: сервер не на зв'язку`);
  });
});

it('переспрямування — це відмова, а не доставка', async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  const hits: string[] = [];
  const server = createServer((req, res) => {
    hits.push(`${req.method} ${req.url}`);
    res.writeHead(req.url === '/hook' ? 302 : 200, { location: '/login' }).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;
    await expect(sendAlert('discord', { discord: { url } }, 'x')).rejects.toMatchObject({ reason: 'rejected', status: 302 });
    expect(hits).toEqual(['POST /hook']);
  } finally {
    server.close();
  }
});

describe('/ready і монітор', () => {
  it('503, якщо перевірки перестали завершуватися; повільний месенджер на це не впливає', async () => {
    const s = setup();
    for (let i = 0; i < 200; i += 1) addServer(s.repository, `S-${i}`, 3 * HOUR);
    s.repository.saveMonitorCheck(iso(START));
    fetchMock.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 9_000));
      return new Response(null, { status: 204 });
    });
    s.start();
    await vi.advanceTimersByTimeAsync(25 * MINUTE);
    expect(fetchMock.mock.calls.length).toBeGreaterThan(100);
    expect(s.monitor.isStalled(5 * MINUTE)).toBe(false);
    vi.spyOn(s.repository, 'listServers').mockImplementation(() => {
      throw new Error('broken');
    });
    await vi.advanceTimersByTimeAsync(20 * MINUTE);
    s.stop();
    expect(s.monitor.isStalled(5 * MINUTE)).toBe(true);
    vi.spyOn(s.monitor, 'isStalled').mockReturnValue(true);
    vi.useRealTimers();
    const res = await request(s.app).get('/ready');
    expect([res.status, res.body.reason]).toEqual([503, 'offline monitor stalled']);
  });
});
