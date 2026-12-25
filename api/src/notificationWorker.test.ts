import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AlertTargets, Destination } from './alertChannels.js';
import { openDb } from './db.js';
import { MonitorState } from './monitorState.js';
import { CRITICAL_HOURLY_LIMIT, DIGEST_INTERVAL_MS, GIVE_UP_MS, HOURLY_LIMIT, LEASE_MS, NotificationStore } from './notificationStore.js';
import { NotificationWorker } from './notificationWorker.js';
import { runOfflineCheck } from './offlineMonitor.js';
import { OperationsRepository } from './repository.js';
import { scheduleNotificationCleanup } from './retention.js';
import { NotificationRequest } from './schemas.js';
import { addApprovedServer, buildTestApp, createTestUser } from './testUtils.js';

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const START = Date.parse('2026-12-25T10:00:00Z');
// Адреси вигадані; fetch підмінено, назовні нічого не йде.
const DISCORD: AlertTargets = { discord: { url: 'https://discord.test/hook' } };
const SLACK: AlertTargets = { slack: { url: 'https://slack.test/hook' } };
const GENERAL: AlertTargets = { 'discord-general': { url: 'https://general.test/hook' } };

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

const titles = (host = '') =>
  fetchMock.mock.calls
    .filter(([url]) => url.includes(host))
    .map(([, init]) => {
      const body = JSON.parse(init.body);
      return /: (.*?)\**$/.exec(String(body.content ?? body.text).split('\n')[0].replaceAll('\\', ''))![1];
    });

function setup(alertTargets: AlertTargets = DISCORD) {
  const ctx = buildTestApp({ alertTargets });
  const store = new NotificationStore(ctx.db);
  const worker = new NotificationWorker(store, ctx.repository, ctx.config, ctx.monitor);
  const server = addApprovedServer(ctx.repository);
  const add = (title: string, overrides: Partial<NotificationRequest> = {}, serverId = server.id) => {
    const input = NotificationRequest.parse({
      schemaVersion: 1,
      notificationId: randomUUID(),
      occurredAt: new Date().toISOString(),
      route: 'alerts',
      severity: 'WARNING',
      title,
      text: 'текст',
      ...overrides,
    });
    const channels = (input.route === 'alerts' ? ['discord', 'slack'] : ['discord-general']) as Destination[];
    store.accept(
      serverId,
      input,
      channels.filter((c) => alertTargets[c]).map((channel) => ({ channel, enabled: ctx.repository.isAlertChannelEnabled(channel) })),
      new Date(),
    );
    return () => store.state(serverId, input.notificationId)!.status;
  };
  const deliveries = () => store.list({ limit: 200 }).notifications.flatMap((n) => n.deliveries);
  return { ...ctx, store, worker, server, add, deliveries };
}

describe('черга доставки', () => {
  it('доставляє по одному, не частіше ніж раз на 2 с, і рівно раз', async () => {
    const { worker, add } = setup();
    const states = [add('a'), add('b'), add('c')];
    expect(states.map((state) => state())).toEqual(['pending', 'pending', 'pending']);
    worker.start();
    await vi.advanceTimersByTimeAsync(1_900);
    expect(titles()).toEqual(['a']);
    await vi.advanceTimersByTimeAsync(10 * SECOND);
    expect(titles()).toEqual(['a', 'b', 'c']);
    expect(states.map((state) => state())).toEqual(['delivered', 'delivered', 'delivered']);
    await worker.stop();
  });

  it('general і alerts ідуть у різні адреси; без каналу — stored', async () => {
    const { worker, add } = setup({ ...DISCORD, ...GENERAL });
    add('тривога');
    add('звіт', { route: 'general', severity: 'SUCCESS' });
    worker.tick();
    await vi.advanceTimersByTimeAsync(0);
    expect(titles('discord.test')).toEqual(['тривога']);
    expect(titles('general.test')).toEqual(['звіт']);
    const noChannel = setup(DISCORD);
    expect(noChannel.add('звіт', { route: 'general' })()).toBe('stored');
  });

  it('черги серверів по колу: 20 повідомлень одного не затримують іншого', async () => {
    const { worker, add, repository } = setup();
    const other = addApprovedServer(repository, 'SRV-02');
    for (let i = 0; i < 20; i += 1) add(`a${i}`);
    add('b0', {}, other.id);
    add('b1', {}, other.id);
    worker.start();
    await vi.advanceTimersByTimeAsync(10 * SECOND);
    await worker.stop();
    expect(titles().slice(0, 5)).toEqual(['a0', 'b0', 'a1', 'b1', 'a2']);
  });

  it('Retry-After діє повністю: до нього канал мовчить, і монітор зв’язку теж', async () => {
    const { worker, add, repository, config, monitor } = setup();
    const state = add('a');
    add('b');
    fetchMock.mockImplementationOnce(async () => reply(429, { 'Retry-After': '900' }));
    worker.start();
    const old = new Date(START - 5 * HOUR).toISOString();
    repository.touchHeartbeat(addApprovedServer(repository, 'SILENT', old).id, old);
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    await runOfflineCheck(repository, config, new Date(), monitor);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(9 * MINUTE + 58 * SECOND);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(state()).toBe('pending');
    await vi.advanceTimersByTimeAsync(10 * SECOND);
    expect(titles()).toEqual(['a', 'a', 'b']);
    await worker.stop();
  });

  it('пауза Retry-After переживає перезапуск', async () => {
    const { worker, add, store, repository, config } = setup();
    add('a');
    fetchMock.mockImplementationOnce(async () => reply(429, { 'Retry-After': '600' }));
    await worker.step('discord');
    const restarted = new NotificationWorker(store, repository, config, new MonitorState());
    vi.setSystemTime(START + 599 * SECOND);
    await restarted.step('discord');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.setSystemTime(START + 601 * SECOND);
    await restarted.step('discord');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['500', async () => reply(500), 'rejected', 500],
    ['немає мережі', async () => Promise.reject(new Error('https://discord.test/hook')), 'network', null],
    ['429 без Retry-After', async () => reply(429), 'rate_limited', 429],
  ])('збій каналу (%s): паузи 30 с, 1, 2 … до 30 хв, потім доставка', async (_name, broken, reason, httpStatus) => {
    const { worker, add, deliveries } = setup();
    const at: number[] = [];
    fetchMock.mockImplementation(async () => {
      at.push(Date.now());
      return broken();
    });
    const state = add('a');
    worker.start();
    await vi.advanceTimersByTimeAsync(100 * MINUTE);
    const gaps = at.slice(1).map((ms, i) => Math.round((ms - at[i]) / SECOND));
    expect(gaps.slice(0, 7)).toEqual([30, 60, 120, 240, 480, 960, 1800]);
    expect(Math.max(...gaps)).toBeLessThanOrEqual(1801);
    expect(deliveries()[0]).toMatchObject({ status: 'pending', reason, httpStatus, attempts: at.length });
    fetchMock.mockImplementation(async () => reply(204));
    await vi.advanceTimersByTimeAsync(31 * MINUTE);
    expect(state()).toBe('delivered');
    await worker.stop();
    const logged = JSON.stringify([vi.mocked(console.warn).mock.calls, vi.mocked(console.error).mock.calls]);
    expect(logged).toContain('discord');
    expect(logged).not.toMatch(/discord\.test|текст/);
  });

  it('таймаут месенджера — теж повтор', async () => {
    const { worker, add, deliveries } = setup();
    add('a');
    fetchMock.mockImplementationOnce(
      (_url, init) => new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted')))),
    );
    worker.start();
    await vi.advanceTimersByTimeAsync(11 * SECOND);
    expect(deliveries()[0]).toMatchObject({ status: 'pending', reason: 'timeout', attempts: 1 });
    await vi.advanceTimersByTimeAsync(31 * SECOND);
    expect(deliveries()[0]).toMatchObject({ status: 'delivered', reason: null, attempts: 2 });
    await worker.stop();
  });

  it('відхилене месенджером повідомлення решти не затримує', async () => {
    const { worker, add } = setup();
    const bad = add('bad');
    const good = add('good');
    fetchMock.mockImplementation(async (_url, init) => reply(init.body.includes('bad') ? 400 : 204));
    worker.start();
    await vi.advanceTimersByTimeAsync(5 * SECOND);
    expect([bad(), good()]).toEqual(['pending', 'delivered']);
    await worker.stop();
  });

  it('72 год без успіху — failed; частково доставлене — partial', async () => {
    const { worker, add } = setup({ ...DISCORD, ...SLACK });
    const run = async (hours: number) => {
      for (let i = 0; i < hours * 12; i += 1) {
        vi.setSystemTime(Date.now() + 5 * MINUTE);
        await worker.step('discord');
        await worker.step('slack');
      }
    };
    fetchMock.mockImplementation(async (url) => reply(url.includes('slack') ? 404 : 204));
    const partial = add('a');
    await run(71);
    expect(partial()).toBe('pending');
    await run(2);
    expect(partial()).toBe('partial');
    fetchMock.mockImplementation(async () => reply(404));
    const failed = add('b');
    await run(73);
    expect(failed()).toBe('failed');
    const calls = fetchMock.mock.calls.length;
    await run(2);
    expect(fetchMock.mock.calls.length).toBe(calls);
  });

  it('72 год діють на всю чергу, а не лише на повідомлення, яке саме надсилають', async () => {
    const { worker, add, store, deliveries } = setup();
    fetchMock.mockImplementation(async () => reply(404));
    const states = Array.from({ length: 200 }, (_, i) => add(`a${i}`, { severity: i % 2 ? 'CRITICAL' : 'ERROR' }));
    const run = async (hours: number) => {
      for (let i = 0; i < hours * 12; i += 1) {
        vi.setSystemTime(Date.now() + 5 * MINUTE);
        await worker.step('discord');
      }
    };
    await run(71);
    expect(states.every((state) => state() === 'pending')).toBe(true);
    await run(2);
    expect(states.every((state) => state() === 'failed')).toBe(true);
    expect(store.list({ limit: 200, status: 'failed' }).notifications).toHaveLength(200);
    expect(new Set(deliveries().map((d) => d.reason))).toEqual(new Set(['rejected', 'expired']));
    fetchMock.mockClear();
    fetchMock.mockImplementation(async () => reply(204));
    await run(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('72 год діють і під час довгої паузи Retry-After, і після простою дашборда', async () => {
    const { worker, add } = setup();
    fetchMock.mockImplementationOnce(async () => reply(429, { 'Retry-After': String(80 * 3600) }));
    const states = [add('a'), add('b')];
    await worker.step('discord');
    vi.setSystemTime(START + GIVE_UP_MS);
    const fresh = add('c');
    await worker.step('discord');
    expect([...states, fresh].map((state) => state())).toEqual(['failed', 'failed', 'pending']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('позначка про затримку: повідомлення, що чекало', async () => {
    const { worker, add } = setup();
    add('a');
    vi.setSystemTime(START + 20 * HOUR);
    await worker.step('discord');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).content).toContain('надіслано із затримкою');
  });

  it('SUCCESS, старший за 24 год, лише зберігається — і на прийомі, і в черзі', async () => {
    const { worker, add } = setup();
    const old = new Date(START - 25 * HOUR).toISOString();
    expect(add('a', { severity: 'SUCCESS', occurredAt: old })()).toBe('stored');
    expect(add('b', { occurredAt: old })()).toBe('pending');
    const waited = add('c', { severity: 'SUCCESS' });
    vi.setSystemTime(START + 25 * HOUR);
    await worker.step('discord');
    expect(titles()).toEqual(['b']);
    expect(waited()).toBe('stored');
  });
});

describe('понад ліміт', () => {
  it('30 за годину, далі одне зведення; тривога іншого сервера проходить', async () => {
    const { worker, add, repository } = setup();
    const other = addApprovedServer(repository, 'SRV-02');
    const states = Array.from({ length: HOURLY_LIMIT + 12 }, (_, i) => add(`a${i}`));
    worker.start();
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(titles()).toHaveLength(HOURLY_LIMIT + 1);
    expect(titles().at(-1)).toBe('ще 12 повідомлень у дашборді');
    expect([states[29](), states[30](), states[41]()]).toEqual(['delivered', 'stored', 'stored']);

    add('пізніша');
    add('b', {}, other.id);
    await vi.advanceTimersByTimeAsync(5 * SECOND);
    expect(titles().at(-1)).toBe('b');
    await vi.advanceTimersByTimeAsync(DIGEST_INTERVAL_MS);
    expect(titles().at(-1)).toBe('ще 1 повідомлення у дашборді');
    await vi.advanceTimersByTimeAsync(HOUR);
    add('нова');
    await vi.advanceTimersByTimeAsync(5 * SECOND);
    expect(titles().at(-1)).toBe('нова');
    await worker.stop();
  });

  it('CRITICAL понад ліміт іде окремо й перед зведенням решти', async () => {
    const { worker, add } = setup();
    for (let i = 0; i < HOURLY_LIMIT + 5; i += 1) add(`a${i}`);
    const critical = [add('диск відмовив', { severity: 'CRITICAL' }), add('копію пошкоджено', { severity: 'CRITICAL' })];
    worker.start();
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(titles().slice(HOURLY_LIMIT)).toEqual(['диск відмовив', 'копію пошкоджено', 'ще 5 повідомлень у дашборді']);
    expect(critical.map((state) => state())).toEqual(['delivered', 'delivered']);
    add('ще одна', { severity: 'CRITICAL' });
    await vi.advanceTimersByTimeAsync(5 * SECOND);
    expect(titles().at(-1)).toBe('ще одна');
    await worker.stop();
  });

  it('CRITICAL, який чекає повтору, у зведення не потрапляє', async () => {
    const { worker, add } = setup();
    for (let i = 0; i < HOURLY_LIMIT + 5; i += 1) add(`a${i}`);
    const critical = add('відхилене', { severity: 'CRITICAL' });
    fetchMock.mockImplementation(async (_url, init) => reply(init.body.includes('відхилене') ? 400 : 204));
    worker.start();
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(titles().filter((title) => title.startsWith('ще '))).toEqual(['ще 5 повідомлень у дашборді']);
    expect(critical()).toBe('pending');
    fetchMock.mockImplementation(async () => reply(204));
    await vi.advanceTimersByTimeAsync(31 * MINUTE);
    expect(critical()).toBe('delivered');
    await worker.stop();
  });

  it('понад власну стелю CRITICAL зведення називає перші з них', async () => {
    const { worker, add } = setup();
    for (let i = 0; i < CRITICAL_HOURLY_LIMIT + 7; i += 1) add(`збій ${i}`, { severity: 'CRITICAL' });
    add('попередження');
    worker.start();
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(titles()).toHaveLength(CRITICAL_HOURLY_LIMIT + 1);
    const digest = JSON.parse(fetchMock.mock.calls.at(-1)![1].body).content.split('\n');
    expect(digest[0]).toContain('ще 8 повідомлень');
    expect(digest.slice(2)).toEqual([
      ...[30, 31, 32, 33, 34].map((n) => `│ 🚨 збій ${n}`),
      'Не названо критичних: 2',
      'Серед них — критичних: 7 · попереджень: 1',
    ]);
    await worker.stop();
  });

  it('невдале зведення повторюється й нічого не губить', async () => {
    const { worker, add } = setup();
    const states = Array.from({ length: HOURLY_LIMIT + 2 }, (_, i) => add(`a${i}`));
    fetchMock.mockImplementation(async (_url, init) => reply(init.body.includes('дашборді') ? 500 : 204));
    worker.start();
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(states.at(-1)!()).toBe('pending');
    fetchMock.mockImplementation(async () => reply(204));
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(states.at(-1)!()).toBe('stored');
    expect(titles().at(-1)).toBe('ще 2 повідомлення у дашборді');
    await worker.stop();
  });
});

describe('спільний канал із монітором зв’язку', () => {
  it('відправки не перетинаються, і монітор не пропускає перевірки', async () => {
    const { worker, add, repository, config, monitor } = setup();
    const old = new Date(START - 5 * HOUR).toISOString();
    repository.touchHeartbeat(addApprovedServer(repository, 'SILENT', old).id, old);
    let active = 0;
    let most = 0;
    fetchMock.mockImplementation(async () => {
      active += 1;
      most = Math.max(most, active);
      await new Promise((resolve) => setTimeout(resolve, 5 * SECOND));
      active -= 1;
      return reply(204);
    });
    add('a');
    worker.tick();
    const check = runOfflineCheck(repository, config, new Date(), monitor);
    await vi.advanceTimersByTimeAsync(11 * SECOND);
    await check;
    expect(titles()).toEqual(['a', "сервер не на зв'язку"]);
    expect(most).toBe(1);
  });
});

describe('вимкнений і прибраний канал', () => {
  it('вимкнення каналу зупиняє його чергу: повідомлення лише збережено', async () => {
    const { worker, add, repository } = setup();
    const admin = await createTestUser(repository, 'admin', 'test-password');
    const state = add('a');
    repository.setAlertChannelEnabled('discord', false, admin.id, new Date().toISOString());
    await worker.step('discord');
    expect(state()).toBe('stored');
    expect(add('b')()).toBe('stored');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('канал, прибраний із .env, чекає 72 год, далі — stored; тексти зникають за строком зберігання', () => {
    const { store, add, config } = setup();
    const state = add('a');
    const clean = () => clearInterval(scheduleNotificationCleanup(store, { ...config, alertTargets: {} }));
    clean();
    expect(state()).toBe('pending');
    vi.setSystemTime(START + GIVE_UP_MS);
    clean();
    expect(state()).toBe('stored');
    vi.setSystemTime(START + 31 * 24 * HOUR);
    clean();
    expect(store.list({ limit: 10 }).notifications).toEqual([]);
  });

  it('недоставлене не видаляється, навіть якщо строк зберігання минув', () => {
    const { store, add } = setup();
    const state = add('a');
    expect(store.deleteOlderThan(new Date(START + HOUR).toISOString())).toBe(0);
    expect(state()).toBe('pending');
  });
});

describe('відкликаний сервер', () => {
  it('його черга більше не йде: стан stored, причина revoked; решта й нова реєстрація її не чіпають', async () => {
    const { worker, add, repository, server, deliveries } = setup();
    const other = addApprovedServer(repository, 'SRV-02');
    const states = [add('a'), add('b')];
    add('чуже', {}, other.id);
    repository.revokeServer(server.id, new Date().toISOString());
    expect(states.map((state) => state())).toEqual(['stored', 'stored']);
    repository.reissueApiKey(server.id, new Date().toISOString());
    worker.start();
    await vi.advanceTimersByTimeAsync(10 * SECOND);
    await worker.stop();
    expect(titles()).toEqual(['чуже']);
    expect(deliveries().filter((d) => d.reason === 'revoked')).toHaveLength(2);
  });

  it('рядок, що лишився pending, не надсилається й без позначки', async () => {
    const { db, worker, add, server } = setup();
    add('a');
    db.prepare("UPDATE servers SET status = 'revoked' WHERE id = ?").run(server.id);
    await worker.step('discord');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('відкликали посеред відправки: доставлене лишається доставленим', async () => {
    const { worker, add, repository, server } = setup();
    const state = add('a');
    fetchMock.mockImplementationOnce(async () => {
      repository.revokeServer(server.id, new Date().toISOString());
      return reply(204);
    });
    await worker.step('discord');
    expect(state()).toBe('delivered');
  });
});

describe('база', () => {
  it('не приймає запис — нічого не надсилається, потім рівно раз', async () => {
    const { db, worker, add } = setup();
    add('a');
    db.pragma('query_only = ON');
    worker.start();
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(vi.mocked(console.error).mock.calls.length).toBeLessThanOrEqual(6);
    db.pragma('query_only = OFF');
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(titles()).toEqual(['a']);
    await worker.stop();
  });

  it('хибний годинник не лишає паузу назавжди', async () => {
    const { worker, add } = setup();
    fetchMock.mockImplementationOnce(async () => reply(500));
    vi.setSystemTime(START + 365 * 24 * HOUR);
    add('a');
    await worker.step('discord');
    vi.setSystemTime(START);
    await worker.step('discord');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('кілька процесів на одній базі', () => {
  function openTwo() {
    const dir = mkdtempSync(path.join(tmpdir(), 'ops-relay-'));
    const processes = [1, 2].map(() => {
      const db = openDb(path.join(dir, 'db.sqlite3'));
      const repository = new OperationsRepository(db);
      const store = new NotificationStore(db);
      return { db, store, repository, worker: new NotificationWorker(store, repository, { alertTargets: DISCORD }, new MonitorState()) };
    });
    const { id } = addApprovedServer(processes[0].repository);
    const add = (title: string, now = new Date()) => {
      const input = NotificationRequest.parse({
        schemaVersion: 1, notificationId: randomUUID(), occurredAt: now.toISOString(), route: 'alerts', severity: 'ERROR', title, text: 'x',
      });
      processes[0].store.accept(id, input, [{ channel: 'discord', enabled: true }], now);
      return () => processes[1].store.state(id, input.notificationId)!.status;
    };
    const close = () => {
      processes.forEach(({ db }) => db.close());
      rmSync(dir, { recursive: true, force: true });
    };
    return { processes, add, close };
  }

  it('два обробники кожне повідомлення надсилають рівно раз', async () => {
    const { processes, add, close } = openTwo();
    for (let i = 0; i < 10; i += 1) add(`m${i}`);
    fetchMock.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 700));
      return reply(204);
    });
    processes.forEach(({ worker }) => worker.start());
    await vi.advanceTimersByTimeAsync(MINUTE);
    await Promise.all(processes.map(({ worker }) => worker.stop()));
    expect(titles()).toEqual(Array.from({ length: 10 }, (_, i) => `m${i}`));
    close();
  });

  it('процес упав посеред доставки: після оренди повідомлення бере інший', async () => {
    const { processes, add, close } = openTwo();
    const state = add('a');
    fetchMock.mockImplementationOnce(() => new Promise(() => undefined));
    void processes[0].worker.step('discord');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.setSystemTime(START + LEASE_MS - 1);
    await processes[1].worker.step('discord');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(state()).toBe('pending');
    vi.setSystemTime(START + LEASE_MS);
    await processes[1].worker.step('discord');
    expect(titles()).toEqual(['a', 'a']);
    expect(state()).toBe('delivered');
    close();
  });
});

it('справжній HTTP: заглушка месенджера отримує тіло Discord без згадок', async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  const bodies: string[] = [];
  const hook = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      bodies.push(body);
      res.writeHead(204).end();
    });
  });
  await new Promise<void>((resolve) => hook.listen(0, '127.0.0.1', resolve));
  try {
    const { worker, add } = setup({ discord: { url: `http://127.0.0.1:${(hook.address() as AddressInfo).port}/hook` } });
    const state = add('@everyone');
    await worker.step('discord');
    expect(state()).toBe('delivered');
    expect(JSON.parse(bodies[0])).toEqual({
      content: '**⚠️ 00000000 · SRV-01: @\u200Beveryone**\n│ текст',
      allowed_mentions: { parse: [] },
    });
  } finally {
    hook.close();
  }
});
