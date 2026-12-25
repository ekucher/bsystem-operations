import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { RequestRateLimiter } from './auth.js';
import { hashSecret } from './crypto.js';
import { MAX_PENDING_SERVERS } from './repository.js';
import { ENROLL_MAX_REQUESTS } from './routes/enroll.js';
import { buildTestApp } from './testUtils.js';

// Еталонні тіла запитів агента. Правило — README, «Сумісність із
// BRAVO-Toolkit»: файли випущеної версії не змінюють, нова версія Toolkit
// додає новий каталог, і всі разом мають прийматися.
const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const load = (file: string) => JSON.parse(readFileSync(path.join(FIXTURES, file), 'utf-8'));
const SERVER_ID = load('toolkit-5.3/enroll.json').serverId as string;

let ctx: ReturnType<typeof buildTestApp>;
let apiKey: string;

const enroll = (body: object, claim = 'claim') =>
  request(ctx.app)
    .post('/api/v1/enroll')
    .set('X-Bootstrap-Secret', 'test-bootstrap-secret')
    .set('X-Enrollment-Claim', claim)
    .send(body);
const send = (file: string) =>
  request(ctx.app)
    .post(file.includes('heartbeat') ? '/api/v1/heartbeat' : '/api/v1/events')
    .set('X-Api-Key', apiKey)
    .send(load(file));
const stored = () => ctx.repository.listRecentEvents(SERVER_ID, 100);

beforeEach(async () => {
  ctx = buildTestApp();
  expect((await enroll(load('toolkit-5.3/enroll.json'))).status).toBe(202);
  const now = new Date().toISOString();
  ctx.repository.approveServer(SERVER_ID, now);
  apiKey = ctx.repository.issueApiKey(SERVER_ID, hashSecret('claim'), now)!;
});

describe('еталонні запити BRAVO-Toolkit', () => {
  const files = readdirSync(FIXTURES).flatMap((dir) =>
    readdirSync(path.join(FIXTURES, dir)).map((name) => `${dir}/${name}`),
  );
  it.each(files.filter((file) => !file.endsWith('enroll.json')))('%s → 202', async (file) => {
    expect((await send(file)).status).toBe(202);
  });

  it('потрапляють у свої потоки', async () => {
    for (const name of ['backup', 'backup-early-exit', 'baza-sync', 'maintenance', 'health']) {
      await send(`toolkit-5.3/event-${name}.json`);
    }
    expect(stored().map((event) => event.stream).sort()).toEqual(['backup', 'backup', 'baza_sync', 'health', 'maintenance']);
    expect(ctx.repository.getServer(SERVER_ID)).toMatchObject({ bravo_version: '5.3.0', server_profile: 'always-on' });
    expect(ctx.repository.getServer(SERVER_ID)?.last_backup_ok_at).not.toBeNull();
  });
});

describe('Toolkit новіший за dashboard', () => {
  it('невідому категорію зберігає як нерозпізнану, з повним тілом', async () => {
    await send('future/event-unknown-category.json');
    const [event] = stored();
    expect(event).toMatchObject({ category: 'restore', stream: 'other', severity: 'WARNING' });
    expect(JSON.parse(event.payload)).toEqual({ message: 'Подія невідомого типу', summary: 'Навчальне відновлення', drill: true });
    expect(ctx.repository.getServer(SERVER_ID)?.last_backup_ok_at).toBeNull();
  });

  it('невідомі поля й значення не відхиляють подію', async () => {
    await send('future/event-unknown-values.json');
    expect(JSON.parse(stored()[0].payload).services).toEqual([{ name: 'BRAVO', status: 'unknown' }]);
  });

  it('категорія з пробілами проходить ту саму перевірку, що й звичайна', async () => {
    const send = (payload: unknown) =>
      request(ctx.app)
        .post('/api/v1/events')
        .set('X-Api-Key', apiKey)
        .send({ category: ' health ', severity: 'SUCCESS', payload });
    expect((await send({ message: 'm', services: [null] })).status).toBe(400);
    expect((await send({ message: 'm' })).status).toBe(202);
    expect(stored().map((event) => event.category)).toEqual(['health']);
  });

  it('подію без категорії відхиляє', async () => {
    const res = await request(ctx.app).post('/api/v1/events').set('X-Api-Key', apiKey).send({ severity: 'SUCCESS', payload: {} });
    expect(res.status).toBe(400);
  });
});

describe('обмеження реєстрації', () => {
  const body = (n: number) => ({
    ...load('toolkit-5.3/enroll.json'),
    serverId: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  });

  it('непідтверджених серверів не більше межі; наявна заявка далі оновлюється', async () => {
    const add = (n: number) =>
      ctx.repository.upsertPendingServer({
        id: body(n).serverId, institutionCode: '0', productType: 'LIMS', hostname: 'SRV', claim: 'claim', now: '2026-01-01T00:00:00.000Z',
      }).outcome;
    for (let n = 0; n < MAX_PENDING_SERVERS; n++) {
      expect(add(n)).toBe('created');
    }
    const rejected = await enroll(body(999));
    expect(rejected.status).toBe(429);
    expect(rejected.body).toEqual({ error: 'too_many_pending' });
    expect((await enroll(body(0))).status).toBe(202);
    ctx.repository.revokeServer(body(1).serverId);
    expect((await enroll(body(999))).status).toBe(202);
  });

  it('частота POST /enroll з однієї адреси обмежена, приймання подій — ні', async () => {
    for (let n = 1; n < ENROLL_MAX_REQUESTS; n++) {
      expect((await enroll(load('toolkit-5.3/enroll.json'))).status).toBe(409);
    }
    const res = await enroll(load('toolkit-5.3/enroll.json'));
    expect(res.status).toBe(429);
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    expect((await send('toolkit-5.3/heartbeat.json')).status).toBe(202);
  });

  it('після вікна лічильник починається знову, адреси рахуються окремо', () => {
    let now = 1_000_000;
    const limiter = new RequestRateLimiter(2, 1000, () => now);
    expect([limiter.hit('a'), limiter.hit('a'), limiter.hit('a'), limiter.hit('b')]).toEqual([0, 0, 1000, 0]);
    now += 1000;
    expect(limiter.hit('a')).toBe(0);
  });
});
