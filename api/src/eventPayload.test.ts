import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { compactPayload, MAX_PAYLOAD_BYTES } from './eventPayload.js';
import { addApprovedServer, buildTestApp, createTestUser } from './testUtils.js';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'toolkit-5.3');
const bytes = (json: string) => Buffer.byteLength(json);

// Більше за будь-яку справжню подію: усі етапи обслуговування й перевірки стану
// разом, кожен із поясненням, причини всіх компонентів і повний знімок служб.
const LARGEST = {
  message: 'Обслуговування завершено: ERROR',
  component: 'Maintenance',
  services: Array.from({ length: 10 }, (_, i) => ({ name: `Служба-${i}`, status: 'running' as const })),
  details: {
    exitCode: 60,
    stages: Array.from({ length: 30 }, (_, i) => ({
      name: `Етап обслуговування ${i}`, status: 'FAIL', details: 'пояснення причини збою. '.repeat(6), durationMs: 1500,
    })),
    componentReasons: Array.from({ length: 8 }, (_, i) => ({ component: `C${i}`, reason: 'причина збою '.repeat(6) })),
  },
};

describe('межа тіла події', () => {
  it('найбільша справжня подія та всі еталони зберігаються дослівно, запас — щонайменше п’ять разів', () => {
    const payloads = readdirSync(FIXTURES)
      .filter((file) => file.startsWith('event-'))
      .map((file) => JSON.parse(readFileSync(path.join(FIXTURES, file), 'utf-8')).payload);
    for (const payload of [LARGEST, ...payloads]) {
      const json = JSON.stringify(payload);
      expect(compactPayload(payload, MAX_PAYLOAD_BYTES)).toBe(json);
      expect(bytes(json) * 5).toBeLessThanOrEqual(MAX_PAYLOAD_BYTES);
    }
  });

  it.each([
    ['довгий текст', { message: 'я'.repeat(500_000), component: 'Archive', details: { exitCode: 40 } }],
    ['багато етапів', { ...LARGEST, details: { stages: Array(10_000).fill({ name: 'n', status: 'FAIL', details: 'd' }), exitCode: 40 } }],
    ['числа, що довшають', { ...LARGEST, details: { a: Array(180_000).fill(1e20), exitCode: 40 } }],
    ['багато полів', { ...LARGEST, details: { ...Object.fromEntries(Array.from({ length: 50_000 }, (_, i) => [`k${i}`, [i]])), exitCode: 40 } }],
  ])('завелика подія коротшає, суть лишається: %s', (_name, payload) => {
    for (const max of [MAX_PAYLOAD_BYTES, 4096]) {
      const json = compactPayload(payload, max);
      expect(bytes(json)).toBeLessThanOrEqual(max);
      const stored = JSON.parse(json);
      expect(stored.message.slice(0, 20)).toBe(payload.message.slice(0, 20));
      expect(stored).toMatchObject({ component: payload.component, details: { truncated: true, exitCode: 40 } });
    }
  });
});

it('найкоротший вигляд зберігає служби, код, стан і невдалі етапи', () => {
  const services = Array.from({ length: 100 }, (_, i) => ({ name: `Служба-${i}`, status: i === 99 ? 'stopped' : 'running' }) as const);
  const stages = Array.from({ length: 30 }, (_, i) => ({ name: `Етап ${i} ${'н'.repeat(500)}`, status: i < 25 ? 'OK' : 'FAIL', details: 'д'.repeat(500) }));
  const payload = { message: 'я'.repeat(1_000), component: 'Health', services, details: { status: 'FAILED', exitCode: 40, stages, junk: Array(9_000).fill(['x'.repeat(100)]) } };
  const json = compactPayload(payload, 4096);
  expect(bytes(json)).toBeLessThanOrEqual(4096);
  const stored = JSON.parse(json);
  expect(stored.details).toMatchObject({ truncated: true, status: 'FAILED', exitCode: 40 });
  expect(stored.details.stages.map((stage: { status: string }) => stage.status)).toEqual(Array(5).fill('FAIL'));
  expect(stored.details.stages[0].name).toMatch(/^Етап 25 /);
  // Коли не вміщуються всі, лишаються насамперед ті, що не працюють.
  expect(stored.services[0]).toEqual({ name: 'Служба-99', status: 'stopped' });
  expect(stored.services.length).toBeGreaterThanOrEqual(10);
  // Найгірший вміст: кожен знак займає в JSON шість байтів.
  const bad = '\u0001'.repeat(5_000);
  const worst = { message: bad, component: bad, services: [{ name: bad, status: 'stopped' as const }], details: { status: bad, exitCode: -Number.MAX_VALUE, stages: [{ name: bad, status: 'FAIL' }] } };
  expect(bytes(compactPayload(worst, 4096))).toBeLessThanOrEqual(4096);
});

describe('прийом завеликого', () => {
  const setup = () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const ctx = buildTestApp();
    const server = addApprovedServer(ctx.repository);
    const post = (port: 'app' | 'ingest', route: string, body: object | string) =>
      request(ctx[port]).post(`/api/v1/${route}`).set('X-Api-Key', server.apiKey).set('Content-Type', 'application/json').send(body);
    return { ...ctx, server, post };
  };

  it.each(['app', 'ingest'] as const)('%s: провалена копія з величезними подробицями лишається проваленою копією', async (port) => {
    const { post, repository, server } = setup();
    const event = (severity: string, status: string) =>
      post(port, 'events', {
        category: 'backup', severity, eventId: randomUUID(),
        payload: { message: 'm', component: 'Archive', details: { junk: Array(100_000).fill('x'), status, exitCode: 40 } },
      });
    expect((await event('ERROR', 'FAILED')).status).toBe(202);
    expect(repository.listRecentEvents(server.id, 1)[0]).toMatchObject({ severity: 'ERROR', stream: 'backup' });
    expect(repository.getServer(server.id)!.last_backup_ok_at).toBeNull();
    expect((await event('SUCCESS', 'COMPLETE')).status).toBe(202);
    expect(repository.getServer(server.id)!.last_backup_ok_at).not.toBeNull();
  });

  it('надто глибока структура не дає 500, за якого агент повторював би її без кінця', async () => {
    const { post } = setup();
    const deep = `{"category":"health","severity":"ERROR","payload":{"message":"m","details":{"a":${'['.repeat(100_000)}${']'.repeat(100_000)}}}}`;
    expect((await post('ingest', 'events', deep)).status).toBe(202);
  });

  it('негодящі версія й служби відкидаються окремо, подія та heartbeat приймаються', async () => {
    const { post, repository, server } = setup();
    for (const port of ['app', 'ingest'] as const) {
      const version = 'v'.repeat(3_000);
      expect((await post(port, 'heartbeat', { bravoVersion: version, serverProfile: 'always-on' })).status).toBe(202);
      const services = [
        { name: 'n'.repeat(1_000), status: 'running' },
        ...Array.from({ length: 150 }, (_, i) => ({ name: `s${i}`, status: 'stopped' })),
      ];
      const res = await post(port, 'events', { category: 'health', severity: 'SUCCESS', bravoVersion: version, payload: { message: 'm', services } });
      expect(res.status).toBe(202);
      const stored = JSON.parse(repository.listRecentEvents(server.id, 1)[0].payload).services;
      expect([stored.length, stored[0].name]).toEqual([100, 's0']);
      expect(repository.getServer(server.id)).toMatchObject({ bravo_version: null, server_profile: 'always-on' });
    }
    await post('ingest', 'heartbeat', { bravoVersion: '5.4.0' });
    expect(repository.getServer(server.id)!.bravo_version).toBe('5.4.0');
  });

  it('один сервер не роздуває огляд', async () => {
    const { app, post, repository } = setup();
    await createTestUser(repository, 'admin', 'test-password');
    const admin = request.agent(app);
    await admin.post('/api/v1/auth/login').send({ username: 'admin', password: 'test-password' });
    for (const category of ['backup', 'maintenance', 'health']) {
      await post('ingest', 'events', { category, severity: 'ERROR', payload: { message: 'я'.repeat(400_000) } });
    }
    expect(bytes((await admin.get('/api/v1/admin/servers')).text)).toBeLessThan(4 * MAX_PAYLOAD_BYTES);
  });
});
