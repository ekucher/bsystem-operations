import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTH_FAILURES_PER_10_MIN } from '../auth.js';
import type { AppConfig } from '../config.js';
import { openDb } from '../db.js';
import { CODE_TTL_MS, EnrollmentCodeStore } from '../enrollmentCodes.js';
import { OperationsRepository } from '../repository.js';
import { addApprovedServer, buildTestApp, createTestUser } from '../testUtils.js';

const CODES = '/api/v1/admin/enrollment-codes';
const NEW = { institutionName: 'Заклад', institutionCode: '00000000', productType: 'LIMS' };
const CLAIM = 'claim-claim-claim-claim';

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function setup(overrides: Partial<AppConfig> = {}) {
  const ctx = buildTestApp(overrides);
  const login = async (role: 'admin' | 'viewer') => {
    await createTestUser(ctx.repository, role, 'test-password', role);
    const agent = request.agent(ctx.app);
    await agent.post('/api/v1/auth/login').send({ username: role, password: 'test-password' });
    return agent;
  };
  const admin = await login('admin');
  const issue = async (body: object = NEW) => {
    const res = await admin.post(CODES).send(body);
    expect(res.status).toBe(201);
    return res.body as { code: string; connectionString: string | null; enrollmentCode: { id: string } };
  };
  const register = (code: string, serverId: string, claim = CLAIM) =>
    request(ctx.app).post('/api/v1/register').set('X-Enrollment-Claim', claim).send({ code, serverId, hostname: 'SRV-01' });
  const beat = (apiKey: string) => request(ctx.app).post('/api/v1/heartbeat').set('X-Api-Key', apiKey).send({});
  return { ...ctx, admin, login, issue, register, beat };
}

describe('видача кодів', () => {
  it('код показано один раз, у базі лише хеш; рядок підключення — з адреси в .env', async () => {
    const { admin, db, issue } = await setup({ publicUrl: 'https://ingest.example' });
    const { code, connectionString, enrollmentCode } = await issue();
    expect(code).toMatch(/^[0-9a-f]{32}$/);
    expect(connectionString).toBe(`https://ingest.example#${code}`);
    expect(enrollmentCode).toMatchObject({ ...NEW, status: 'active', serverId: null, createdBy: 'admin' });
    const list = await admin.get(CODES);
    expect(list.body.codes).toEqual([enrollmentCode]);
    expect(list.text + JSON.stringify(db.prepare('SELECT * FROM enrollment_codes').all())).not.toContain(code);
  });

  it('без адреси рядка немає; потрібні всі поля нового сервера; лише admin', async () => {
    const { app, admin, issue, login } = await setup();
    expect((await issue()).connectionString).toBeNull();
    for (const field of Object.keys(NEW)) {
      expect((await admin.post(CODES).send({ ...NEW, [field]: undefined })).status).toBe(400);
    }
    expect((await admin.post(CODES).send({ ...NEW, institutionName: ' \u202e' })).status).toBe(400);
    expect((await admin.post(CODES).send({ serverId: randomUUID() })).status).toBe(404);
    expect((await admin.post(CODES).set('Origin', 'https://evil.test').send(NEW)).status).toBe(403);
    const viewer = await login('viewer');
    expect((await viewer.get(CODES)).status).toBe(403);
    expect((await viewer.post(CODES).send(NEW)).status).toBe(403);
    expect((await request(app).post(CODES).send(NEW)).status).toBe(401);
  });

  it('скасований код не діє; вдруге й використаний — 409', async () => {
    const { admin, issue, register } = await setup();
    const first = await issue();
    const revoke = (id: string) => admin.post(`${CODES}/${id}/revoke`);
    expect((await revoke(first.enrollmentCode.id)).body.enrollmentCode.status).toBe('revoked');
    expect((await register(first.code, randomUUID())).status).toBe(401);
    expect((await revoke(first.enrollmentCode.id)).status).toBe(409);
    expect((await revoke(randomUUID())).status).toBe(404);
    const second = await issue();
    await register(second.code, randomUUID());
    expect((await revoke(second.enrollmentCode.id)).body).toEqual({ error: 'not_active', status: 'used' });
  });
});

describe('реєстрація', () => {
  it('сервер одразу підтверджено з назвою закладу із запису підтримки; дія в журналі', async () => {
    const { admin, issue, register, beat, repository } = await setup();
    const { code } = await issue();
    const serverId = randomUUID();
    const res = await register(code, serverId);
    expect(res.headers['cache-control']).toBe('no-store');
    expect((await beat(res.body.apiKey)).status).toBe(202);
    const detail = (await admin.get(`/api/v1/admin/servers/${serverId}`)).body;
    expect(detail.server).toMatchObject({
      status: 'approved', institution_name: 'Заклад', institution_code: '00000000', hostname: 'SRV-01',
      registered_by_code: true, isOnline: true,
    });
    expect(detail.recentActions).toMatchObject([{ action: 'approve', reason: 'Код підключення' }]);
    expect(JSON.stringify(detail)).not.toMatch(/hash|bop_/);
    expect(repository.listServers()).toHaveLength(1);
  });

  it('відповідь загубилася: новий ключ діє, попередній — ні; після використання код закрито', async () => {
    const { issue, register, beat } = await setup();
    const { code } = await issue();
    const serverId = randomUUID();
    const first = (await register(code, serverId)).body.apiKey;
    const second = (await register(code, serverId)).body.apiKey;
    expect(second).not.toBe(first);
    expect((await beat(first)).status).toBe(401);
    expect((await register(code, serverId, 'other-other-other-other')).status).toBe(401);
    expect((await register(code, randomUUID())).status).toBe(401);
    expect((await beat(second)).status).toBe(202);
    expect((await register(code, serverId)).status).toBe(401);
    expect((await beat(second)).status).toBe(202);
  });

  it('усі відмови однакові до байта; у журналі є причина, але немає коду', async () => {
    const { db, admin, issue, register, repository } = await setup();
    const existing = addApprovedServer(repository);
    const expired = await issue();
    db.prepare('UPDATE enrollment_codes SET expires_at = ? WHERE id = ?').run(new Date().toISOString(), expired.enrollmentCode.id);
    const revoked = await issue();
    await admin.post(`${CODES}/${revoked.enrollmentCode.id}/revoke`);
    const used = await issue();
    await register(used.code, randomUUID());
    const fresh = await issue();
    const targeted = await issue({ serverId: existing.id });
    const answers = [
      await register('0'.repeat(32), randomUUID()),
      await register('не код', randomUUID()),
      await register(expired.code, randomUUID()),
      await register(revoked.code, randomUUID()),
      await register(used.code, randomUUID()),
      await register(fresh.code, existing.id),
      await register(targeted.code, randomUUID()),
    ];
    expect(new Set(answers.map((res) => `${res.status} ${res.text}`))).toEqual(new Set(['401 {"error":"code_rejected"}']));
    const logged = warn.mock.calls.flat().join('\n');
    // Невідомий код рядка не пише: перебір витіснив би решту журналу.
    expect(logged).not.toContain('unknown');
    for (const reason of ['expired', 'revoked', 'already used', 'already registered', 'another server']) {
      expect(logged).toContain(reason);
    }
    for (const { code } of [expired, revoked, used, fresh, targeted]) {
      expect(logged).not.toContain(code);
    }
    // Відмова не витрачає код.
    expect((await register(fresh.code, randomUUID())).status).toBe(200);
  });

  it('код діє 7 днів', async () => {
    const { issue, register } = await setup();
    const [a, b] = [await issue(), await issue()];
    const now = Date.now();
    vi.useFakeTimers({ now: now + CODE_TTL_MS - 60_000, toFake: ['Date'] });
    expect((await register(a.code, randomUUID())).status).toBe(200);
    vi.setSystemTime(now + CODE_TTL_MS + 60_000);
    expect((await register(b.code, randomUUID())).status).toBe(401);
  });

  it('одночасні запити з різними парами: код дістається рівно одній', async () => {
    const { issue, register, repository } = await setup();
    const { code } = await issue();
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) => register(code, randomUUID(), `${CLAIM}-${i}`)));
    expect(results.filter((res) => res.status === 200)).toHaveLength(1);
    expect(repository.listServers()).toHaveLength(1);
  });

  it('два процеси на одній базі: друга пара отримує відмову, та сама — новий ключ', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ops-codes-'));
    const processes = [1, 2].map(() => {
      const db = openDb(path.join(dir, 'db.sqlite3'));
      const repository = new OperationsRepository(db);
      return { db, repository, codes: new EnrollmentCodeStore(db, repository) };
    });
    const admin = await createTestUser(processes[0].repository, 'admin', 'test-password');
    const now = new Date();
    const { code } = processes[0].codes.issue({
      institutionName: 'Заклад', institutionCode: '0', productType: 'LIMS', serverId: null, adminUserId: admin.id, now,
    });
    const input = { code, serverId: randomUUID(), claim: CLAIM, hostname: 'SRV', now: now.toISOString() };
    expect(processes[0].codes.register(input).ok).toBe(true);
    expect(processes[1].codes.register({ ...input, serverId: randomUUID() }).ok).toBe(false);
    expect(processes[1].codes.register(input).ok).toBe(true);
    processes.forEach(({ db }) => db.close());
    rmSync(dir, { recursive: true, force: true });
  });

  it(`після ${AUTH_FAILURES_PER_10_MIN} невдалих спроб адреса чекає, код лишається чинним`, async () => {
    const { issue, register } = await setup();
    const { code } = await issue();
    for (let i = 0; i < AUTH_FAILURES_PER_10_MIN; i += 1) {
      expect((await register('0'.repeat(32), randomUUID())).status).toBe(401);
    }
    const blocked = await register(code, randomUUID());
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    vi.useFakeTimers({ now: Date.now() + 11 * 60_000, toFake: ['Date'] });
    expect((await register(code, randomUUID())).status).toBe(200);
  });
});

describe('serverId', () => {
  it('іншим регістром — той самий сервер, другого рядка немає', async () => {
    const { db, issue, register, repository } = await setup();
    const { id } = addApprovedServer(repository);
    expect((await register((await issue()).code, id.toUpperCase())).status).toBe(401);
    expect((await register((await issue({ serverId: id })).code, id.toUpperCase())).status).toBe(200);
    // Рядок, який /enroll колись записав великими літерами.
    db.pragma('foreign_keys = OFF');
    for (const [table, column] of [['servers', 'id'], ['enrollment_codes', 'server_id'], ['enrollment_codes', 'used_server_id']]) {
      db.exec(`UPDATE ${table} SET ${column} = upper(${column})`);
    }
    const { code } = await issue({ serverId: id.toUpperCase() });
    expect((await register(code, id)).status).toBe(200);
    expect(repository.listServers()).toHaveLength(1);
    const fresh = randomUUID().toUpperCase();
    await register((await issue()).code, fresh);
    expect(repository.getServer(fresh.toLowerCase())).toBeDefined();
  });
});

describe('заміна ключа й відкликання', () => {
  it('код для наявного сервера: старий ключ діє до реєстрації, потім лише новий; історія лишається', async () => {
    const { admin, issue, register, beat, repository } = await setup();
    const { id, apiKey } = addApprovedServer(repository, 'OLD');
    const created = repository.getServer(id)!.approved_at;
    const { code } = await issue({ serverId: id, institutionName: 'Заклад' });
    expect((await beat(apiKey)).status).toBe(202);
    const replaced = await register(code, id);
    expect(replaced.body).toMatchObject({ institutionName: 'Заклад', institutionCode: '00000000', productType: 'LIMS' });
    expect((await beat(apiKey)).status).toBe(401);
    expect((await beat(replaced.body.apiKey)).status).toBe(202);
    expect(repository.getServer(id)).toMatchObject({ approved_at: created, hostname: 'SRV-01' });
    expect(repository.listAdminActions(id)).toMatchObject([{ action: 'reissue' }]);
    // Ключ такого сервера через /enroll не забрати, тож reissue відмовляє.
    const reissue = await admin.post(`/api/v1/admin/servers/${id}/reissue`).send({});
    expect([reissue.status, reissue.body.error]).toEqual([409, 'use_enrollment_code']);
    expect((await beat(replaced.body.apiKey)).status).toBe(202);
  });

  it('новий код для сервера скасовує попередній', async () => {
    const { issue, register, repository } = await setup();
    const { id } = addApprovedServer(repository);
    const [first, second] = [await issue({ serverId: id }), await issue({ serverId: id })];
    expect((await register(first.code, id)).status).toBe(401);
    expect((await register(second.code, id)).status).toBe(200);
  });

  it('відкликання діє одразу й для ключа, і для ще не закритого коду; повертає лише новий код', async () => {
    const { admin, issue, register, beat } = await setup();
    const { code } = await issue();
    const id = randomUUID();
    const { apiKey } = (await register(code, id)).body;
    expect((await admin.post(`/api/v1/admin/servers/${id}/revoke`).send({})).status).toBe(200);
    expect((await beat(apiKey)).status).toBe(401);
    expect((await register(code, id)).status).toBe(401);
    const again = await issue({ serverId: id });
    const restored = await register(again.code, id);
    expect((await beat(restored.body.apiKey)).status).toBe(202);
  });
});
