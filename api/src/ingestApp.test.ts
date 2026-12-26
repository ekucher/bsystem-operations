import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readdirSync, readFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Express } from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTH_FAILURES_PER_10_MIN, clientAddress } from './auth.js';
import { createIngestApp, EVENT_BYTES_PER_DAY, EVENT_BYTES_PER_DAY_BRIEF, EVENTS_PER_10_MIN } from './ingestApp.js';
import { addApprovedServer, buildTestApp, createTestUser } from './testUtils.js';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'toolkit-5.3');

let log: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

function setup() {
  const ctx = buildTestApp();
  return { ...ctx, server: addApprovedServer(ctx.repository) };
}
const notification = (overrides: object = {}) => ({
  schemaVersion: 1, notificationId: randomUUID(), occurredAt: new Date().toISOString(), route: 'alerts', severity: 'ERROR',
  title: 'збій копії', text: 'таємний текст', ...overrides,
});

// Усі маршрути застосунку: зі стека Express, а не зі списку, який можна
// забути доповнити.
function routes(app: Express): string[] {
  type Layer = { route?: { path: string; methods: Record<string, boolean> }; handle: { stack?: Layer[] } };
  const walk = (stack: Layer[]): string[] =>
    stack.flatMap((layer) =>
      layer.route
        ? Object.keys(layer.route.methods).map((method) => `${method.toUpperCase()} ${layer.route!.path}`)
        : walk(layer.handle.stack ?? []),
    );
  return walk((app as unknown as { _router: { stack: Layer[] } })._router.stack);
}

describe('що видно на порту закладів', () => {
  it('рівно сім маршрутів', () => {
    expect(routes(setup().ingest).sort()).toEqual([
      'GET /notifications/:notificationId',
      'GET /ready',
      'POST /events',
      'POST /heartbeat',
      'POST /notifications',
      'POST /passport',
      'POST /register',
    ]);
  });

  it('решта маршрутів основного порту — 404, навіть із чинною сесією', async () => {
    const { app, ingest, repository } = setup();
    await createTestUser(repository, 'admin', 'test-password');
    const login = await request(app).post('/api/v1/auth/login').send({ username: 'admin', password: 'test-password' });
    const cookie = login.headers['set-cookie'];
    const own = new Set(routes(ingest));
    const closed = routes(app).filter((route) => !own.has(route));
    expect(closed.length).toBeGreaterThan(15);
    for (const route of [...closed, 'GET /', 'GET /index.html']) {
      const [method, target] = route.split(' ');
      const url = `${target === '/health' || !closed.includes(route) ? '' : '/api/v1'}${target.replace(/:\w+/g, 'x')}`;
      const res = await request(ingest)[method.toLowerCase() as 'get'](url).set('Cookie', cookie);
      expect([route, res.status, res.body]).toEqual([route, 404, { error: 'not_found' }]);
    }
  });

  it('/ready не розкриває причини; версії й платформи ніде немає', async () => {
    const { ingest, app, db } = setup();
    const ok = await request(ingest).get('/ready');
    expect([ok.status, ok.body, ok.headers['x-powered-by']]).toEqual([200, { status: 'ok' }, undefined]);
    db.close();
    const down = await request(ingest).get('/ready');
    expect([down.status, down.body]).toEqual([503, { status: 'error' }]);
    expect((await request(app).get('/ready')).body.reason).toBe('database unavailable');
  });
});

describe('події та heartbeat такі самі, як на основному порту', () => {
  it.each(readdirSync(FIXTURES).filter((file) => file !== 'enroll.json'))('%s', async (file) => {
    const { ingest, server, repository } = setup();
    const res = await request(ingest)
      .post(file.startsWith('heartbeat') ? '/api/v1/heartbeat' : '/api/v1/events')
      .set('X-Api-Key', server.apiKey)
      .send(JSON.parse(readFileSync(path.join(FIXTURES, file), 'utf-8')));
    expect(res.status).toBe(202);
    expect(repository.getServer(server.id)!.last_seen_at).not.toBeNull();
  });
});

describe('обмеження', () => {
  it('ключ перевіряється до тіла: відповідь приходить, хоча тіла ще не надіслано', async () => {
    const { ingest } = setup();
    const http = ingest.listen(0, '127.0.0.1');
    await new Promise((resolve) => http.once('listening', resolve));
    try {
      for (const route of ['events', 'heartbeat', 'notifications']) {
        const socket = connect((http.address() as AddressInfo).port, '127.0.0.1');
        socket.write(`POST /api/v1/${route} HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 1000\r\n\r\n`);
        const answer = await new Promise<string>((resolve) => socket.once('data', (data) => resolve(String(data))));
        expect(answer).toMatch(/^HTTP\/1\.1 401 /);
        socket.destroy();
      }
    } finally {
      http.closeAllConnections();
      http.close();
    }
  });

  it('межі тіла: register 4 КБ, notifications 16 КБ, events 1 МБ', async () => {
    const { ingest, server } = setup();
    const post = (route: string, bytes: number) =>
      request(ingest).post(`/api/v1/${route}`).set('X-Api-Key', server.apiKey).send({ padding: 'x'.repeat(bytes) });
    expect([(await post('register', 4_000)).status, (await post('register', 4_100)).status]).toEqual([400, 413]);
    expect([(await post('notifications', 16_000)).status, (await post('notifications', 16_400)).status]).toEqual([400, 413]);
    expect([(await post('events', 1_000_000)).status, (await post('events', 1_050_000)).status]).toEqual([400, 413]);
  });

  it('невдалі ключі з однієї адреси → 429, справний сервер за тією ж адресою працює', async () => {
    const { ingest, server } = setup();
    const post = (key: string, address = '192.0.2.1') =>
      request(ingest).post('/api/v1/heartbeat').set('X-Api-Key', key).set('X-Forwarded-For', address).send({});
    for (let i = 0; i < AUTH_FAILURES_PER_10_MIN; i += 1) {
      expect((await post('bad')).status).toBe(401);
    }
    const blocked = await post('bad');
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    expect((await post(server.apiKey)).status).toBe(202);
    // Довіра рівно одному проксі: дописана клієнтом адреса не рятує.
    expect((await post('bad', '203.0.113.9, 192.0.2.1')).status).toBe(429);
    expect((await post('bad', '192.0.2.2')).status).toBe(401);
  });

  it('невдалі ключі не блокують реєстрацію за тією ж адресою, і навпаки', async () => {
    const { ingest } = setup();
    const post = (route: string, body: object) =>
      request(ingest).post(`/api/v1/${route}`).set('X-Api-Key', 'bad').set('X-Enrollment-Claim', 'claim-claim-claim-claim').send(body);
    const register = () => post('register', { code: 'x', serverId: randomUUID(), hostname: 'h' });
    for (let i = 0; i <= AUTH_FAILURES_PER_10_MIN; i += 1) await post('heartbeat', {});
    expect((await post('heartbeat', {})).status).toBe(429);
    expect((await register()).status).toBe(401);
  });

  it('частота подій обмежена для ключа', async () => {
    const { ingest, server, repository } = setup();
    const other = addApprovedServer(repository, 'SRV-02');
    const post = (key: string) => request(ingest).post('/api/v1/heartbeat').set('X-Api-Key', key).send({});
    for (let i = 0; i < EVENTS_PER_10_MIN; i += 1) await post(server.apiKey);
    expect((await post(server.apiKey)).status).toBe(429);
    expect((await post(other.apiKey)).status).toBe(202);
  });

  it('добовий обсяг рахується за базою: далі події коротшають, потім чекають; перезапуск не обнуляє', async () => {
    const ctx = setup();
    const { db, server, repository } = ctx;
    const event = (app = ctx.ingest) =>
      request(app)
        .post('/api/v1/events')
        .set('X-Api-Key', server.apiKey)
        .send({
          category: 'backup', severity: 'ERROR', eventId: randomUUID(),
          payload: { message: 'Резервна копія не вдалася', component: 'Archive', details: { exitCode: 40, note: 'я'.repeat(10_000) } },
        });
    const fill = (bytes: number) =>
      db.prepare("UPDATE events SET payload = ? WHERE id = (SELECT MIN(id) FROM events)").run('x'.repeat(bytes));
    const last = () => JSON.parse(repository.listRecentEvents(server.id, 1)[0].payload);
    await event();
    expect(last().details.note).toHaveLength(10_000);
    fill(EVENT_BYTES_PER_DAY);
    const restarted = createIngestApp(repository, ctx.config, db, ctx.monitor);
    expect((await event(restarted)).status).toBe(202);
    expect(last()).toMatchObject({ message: 'Резервна копія не вдалася', component: 'Archive', details: { exitCode: 40, truncated: true } });
    expect(JSON.stringify(last()).length).toBeLessThan(4096);
    fill(EVENT_BYTES_PER_DAY_BRIEF);
    const full = await event(restarted);
    expect([full.status, Number(full.headers['retry-after'])]).toEqual([429, 3600]);
    const beat = await request(restarted).post('/api/v1/heartbeat').set('X-Api-Key', server.apiKey).send({});
    expect(beat.status).toBe(202);
    db.prepare('UPDATE events SET created_at = ?').run(new Date(Date.now() - 25 * 3_600_000).toISOString());
    expect((await event(restarted)).status).toBe(202);
  });

  it('паралельні запити добової межі не обходять', async () => {
    const { db, ingest, server, repository } = setup();
    db.prepare("INSERT INTO events (server_id, category, severity, payload, created_at) VALUES (?, 'backup', 'ERROR', ?, ?)").run(
      server.id, 'x'.repeat(EVENT_BYTES_PER_DAY_BRIEF - 10_000), new Date().toISOString(),
    );
    const listener = ingest.listen(0, '127.0.0.1');
    await once(listener, 'listening');
    const checked = vi.spyOn(repository, 'storedEventBytes');
    const body = JSON.stringify({ category: 'backup', severity: 'ERROR', payload: { message: 'm', details: { note: 'x'.repeat(30_000) } } });
    try {
      // Усі проходять першу перевірку, і лише тоді надходить решта тіла.
      const requests = Array.from({ length: 20 }, () => {
        const req = httpRequest({
          port: (listener.address() as AddressInfo).port, host: '127.0.0.1', path: '/api/v1/events', method: 'POST', agent: false,
          headers: { 'X-Api-Key': server.apiKey, 'Content-Type': 'application/json', 'Content-Length': body.length },
        });
        const status = new Promise<number>((resolve, reject) => {
          req.on('error', reject).on('response', (res) => resolve(res.resume().statusCode!));
        });
        req.write(body.slice(0, 10));
        return { req, status };
      });
      await vi.waitFor(() => expect(checked).toHaveBeenCalledTimes(20));
      requests.forEach(({ req }) => req.end(body.slice(10)));
      expect(new Set(await Promise.all(requests.map(({ status }) => status)))).toEqual(new Set([202, 429]));
      expect(repository.storedEventBytes(server.id, '2000')).toBeLessThan(EVENT_BYTES_PER_DAY_BRIEF + 4096);
    } finally {
      listener.close();
    }
  });

  it('IPv6 рахується за /64', () => {
    const of = (ip: string) => clientAddress({ ip });
    expect(of('2001:db8:1:2:aaaa::1')).toBe(of('2001:0DB8:1:2::ffff'));
    expect(of('2001:db8:1:2::1')).not.toBe(of('2001:db8:1:3::1'));
    expect(of('::1')).toBe('0:0:0:0');
    expect(of('::ffff:192.0.2.1')).toBe('192.0.2.1');
  });
});

it('журнал: метод, маршрут, код і номери — без тіла, ключів, заголовків, адрес і чужих URL', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  const { ingest, server } = setup();
  const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const body = notification();
  const post = (route: string, payload: object | string, key = server.apiKey) =>
    request(ingest)
      .post(`/api/v1/${route}?secret-in-url=1`)
      .set('X-Api-Key', key)
      .set('X-Enrollment-Claim', 'claim-claim-claim-claim')
      .set('X-Forwarded-For', '192.0.2.77')
      .set('Content-Type', 'application/json')
      .send(payload);
  await post('notifications', body);
  await post('notifications', '{"title":"таємний');
  await post('notifications', body, 'bop_wrong-key');
  await post('register', { code: '1'.repeat(32), serverId: randomUUID(), hostname: 'таємний' });
  await request(ingest).get('/wp-login.php');
  for (let i = 0; i < 60; i += 1) await post('heartbeat', {}, 'bop_wrong-key');
  // Без чинного ключа — жодного рядка одразу, лише підсумок за хвилину.
  expect(log.mock.calls).toHaveLength(2);
  vi.advanceTimersByTime(60_000);
  vi.useRealTimers();
  const lines = log.mock.calls.map(([line]: unknown[]) => line);
  expect(lines).toEqual([
    `ingest: POST /notifications 202 server=${server.id} notification=${body.notificationId}`,
    `ingest: POST /notifications 400 server=${server.id}`,
    'ingest: POST /notifications 401 server=- count=1',
    'ingest: POST /register 401 server=- count=1',
    'ingest: POST /heartbeat 401 server=- count=29',
    'ingest: POST /heartbeat 429 server=- count=31',
  ]);
  const all = JSON.stringify([lines, vi.mocked(console.warn).mock.calls, error.mock.calls]);
  expect(all).not.toMatch(/таємний|bop_|claim-|1{32}|192\.0\.2|secret-in-url|wp-login/);
});
