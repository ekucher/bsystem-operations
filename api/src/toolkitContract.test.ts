import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Express } from 'express';
import type { Db } from './db.js';
import type { OperationsRepository } from './repository.js';
import { buildTestApp, createTestUser } from './testUtils.js';

// Тіла подій тут повторюють те, що фактично серіалізує BRAVO-Toolkit 5.3
// (modules/BRAVO.Operations та виклики Send-BRAVOOperationsEventSafely в
// Archive/Health/Maintenance), а не те, що описує наша схема: розбіжність
// між ними — саме те, що ці тести мають ловити.
const SERVER_ID = '66666666-6666-4666-8666-666666666666';
const CLAIM = 'agent-claim';
const HOUR = 3_600_000;

// Формат [DateTime]::ToString('o') — сім знаків після секунд.
function toolkitTime(msAgo: number): string {
  return new Date(Date.now() - msAgo).toISOString().replace('Z', '0000Z');
}

function envelope(msAgo = 0): Record<string, unknown> {
  return { eventId: randomUUID(), occurredAt: toolkitTime(msAgo), schemaVersion: 1 };
}

function archiveRun(severity: string, msAgo: number, status = 'COMPLETE'): Record<string, unknown> {
  return {
    ...envelope(msAgo),
    category: 'backup',
    severity,
    payload: {
      message: `Generation 20260101_230000: ${status}`,
      component: 'Archive',
      details: {
        generationId: '20260101_230000',
        status,
        exitCode: severity === 'SUCCESS' ? 0 : 40,
        exitCodeName: severity === 'SUCCESS' ? 'Success' : 'LocalArchiveFailed',
        snapshotSetId: null,
        stages: [{ name: 'DATA', status: 'OK', details: null, durationMs: 1200.0 }],
        componentReasons: [],
      },
    },
  };
}

function bazaSync(severity: string, msAgo: number): Record<string, unknown> {
  return {
    ...envelope(msAgo),
    category: 'backup',
    severity,
    payload: {
      message: 'Синхронізація BAZA (-SyncBAZA): УСПІШНО',
      component: 'Archive',
      details: { syncBaza: true, runOutcome: 'УСПІШНО', exitCode: 0, exitCodeName: 'Success' },
    },
  };
}

describe('контракт BRAVO-Toolkit 5.3', () => {
  let app: Express;
  let repository: OperationsRepository;
  let db: Db;
  let admin: ReturnType<typeof request.agent>;
  let apiKey: string;

  const poll = () =>
    request(app)
      .get(`/api/v1/enroll/${SERVER_ID}`)
      .set('X-Bootstrap-Secret', 'test-bootstrap-secret')
      .set('X-Enrollment-Claim', CLAIM);
  const send = (body: Record<string, unknown>, key = apiKey) =>
    request(app).post('/api/v1/events').set('X-Api-Key', key).send(body);
  const overview = async () => (await admin.get('/api/v1/admin/servers')).body.servers[0];

  beforeEach(async () => {
    ({ app, repository, db } = buildTestApp());
    await createTestUser(repository, 'admin', 'test-password', 'admin');
    admin = request.agent(app);
    await admin.post('/api/v1/auth/login').send({ username: 'admin', password: 'test-password' });
    await request(app)
      .post('/api/v1/enroll')
      .set('X-Bootstrap-Secret', 'test-bootstrap-secret')
      .set('X-Enrollment-Claim', CLAIM)
      .send({ serverId: SERVER_ID, institutionCode: '00000000', productType: 'LIMS', hostname: 'SRV-01' });
    await admin.post(`/api/v1/admin/servers/${SERVER_ID}/approve`);
    apiKey = (await poll()).body.apiKey as string;
  });

  it('приймає знімок служб із ключами Name/Status і зберігає його як name/status', async () => {
    const res = await send({
      ...envelope(),
      category: 'health',
      severity: 'SUCCESS',
      payload: {
        message: 'Health-перевірку завершено успішно',
        component: 'Health',
        services: [
          { Name: 'BRAVO', Status: 'running' },
          { Name: 'exchangAPI', Status: 'stopped' },
        ],
      },
    });
    expect(res.status).toBe(202);
    expect((await overview()).services.items).toEqual([
      { name: 'BRAVO', status: 'running' },
      { name: 'exchangAPI', status: 'stopped' },
    ]);
  });

  it('відхиляє невідомий стан служби', async () => {
    const res = await send({
      ...envelope(),
      category: 'health',
      severity: 'SUCCESS',
      payload: { message: 'x', services: [{ Name: 'BRAVO', Status: 'paused' }] },
    });
    expect(res.status).toBe(400);
  });

  it('пам’ятає служби, коли наступна Health-подія знімка не несе', async () => {
    await send({
      ...envelope(HOUR),
      category: 'health',
      severity: 'SUCCESS',
      payload: { message: 'ok', services: [{ Name: 'BRAVO', Status: 'running' }] },
    });
    await send({
      ...envelope(),
      category: 'health',
      severity: 'CRITICAL',
      payload: { message: 'Недоступне середовище виконання BRAVO Health', details: { failedPath: 'D:\\X', isPrivilegeFailure: false } },
    });
    const server = await overview();
    expect(server.latestByCategory.health.severity).toBe('CRITICAL');
    expect(server.services.items).toEqual([{ name: 'BRAVO', status: 'running' }]);
  });

  it('сервер, що надсилає лише події (без heartbeat), на зв’язку', async () => {
    db.prepare('UPDATE servers SET approved_at = ? WHERE id = ?').run(new Date(Date.now() - 100 * HOUR).toISOString(), SERVER_ID);
    expect((await overview()).isOnline).toBe(false);
    await send(archiveRun('SUCCESS', 0));
    const server = await overview();
    expect(server.last_heartbeat_at).toBeNull();
    expect(server.isOnline).toBe(true);
  });

  it('успішна синхронізація BAZA не приховує провалений бекап', async () => {
    await send(archiveRun('ERROR', 5 * HOUR, 'FAILED'));
    await send(bazaSync('SUCCESS', HOUR));
    const { latestByCategory } = await overview();
    expect(latestByCategory.backup.severity).toBe('ERROR');
    expect(latestByCategory.bazaSync.severity).toBe('SUCCESS');
  });

  it('пропуск через зайнятий екземпляр (код 20) не є результатом бекапу', async () => {
    await send(archiveRun('SUCCESS', 5 * HOUR));
    await send({
      ...envelope(HOUR),
      category: 'backup',
      severity: 'WARNING',
      payload: {
        message: 'Прогін BRAVO_ARCHIV завершився без зведення generation (код завершення 20 / SkippedLockBusy)',
        component: 'Archive',
        details: { earlyTermination: true, exitCode: 20, exitCodeName: 'SkippedLockBusy' },
      },
    });
    expect((await overview()).latestByCategory.backup.severity).toBe('SUCCESS');
  });

  it('рахує прострочення від останнього УСПІШНОГО бекапу', async () => {
    db.prepare('UPDATE servers SET approved_at = ? WHERE id = ?').run(new Date(Date.now() - 100 * HOUR).toISOString(), SERVER_ID);
    expect((await overview()).backupOverdue).toBe(true); // жодного бекапу

    await send(archiveRun('SUCCESS', 31 * HOUR));
    expect((await overview()).backupOverdue).toBe(true);

    // Збій, неповний набір і синхронізація прострочення не знімають.
    await send(archiveRun('ERROR', 7 * HOUR));
    await send(archiveRun('WARNING', 6 * HOUR, 'INCOMPLETE'));
    await send(bazaSync('SUCCESS', HOUR));
    expect((await overview()).backupOverdue).toBe(true);

    await send(archiveRun('SUCCESS', 29 * HOUR));
    const server = await overview();
    expect(server.backupOverdue).toBe(false);
    expect(server.latestByCategory.backup.payload.details.status).toBe('INCOMPLETE');
  });

  it('щойно підтверджений сервер без бекапу ще не прострочений', async () => {
    expect((await overview()).backupOverdue).toBe(false);
  });

  it('годинник сервера, що поспішає, не робить бекап вічно свіжим', async () => {
    await send(archiveRun('SUCCESS', -1000 * HOUR));
    const { last_backup_ok_at: at } = await overview();
    expect(Date.parse(at)).toBeLessThanOrEqual(Date.now());
  });

  it('ретенція подій не стирає час останнього успішного бекапу', async () => {
    await send(archiveRun('SUCCESS', HOUR));
    repository.deleteEventsOlderThan(new Date(Date.now() + HOUR).toISOString());
    expect((await overview()).last_backup_ok_at).not.toBeNull();
  });

  it('бере версію Toolkit із події, якщо агент її надіслав', async () => {
    await send({ ...archiveRun('SUCCESS', 0), bravoVersion: '5.3.0' });
    await send(bazaSync('SUCCESS', 0));
    expect((await overview()).bravo_version).toBe('5.3.0');
  });

  it('зіпсоване або завелике тіло — 4xx, а не 500 (інакше агент ретраїть його вічно)', async () => {
    const malformed = await request(app)
      .post('/api/v1/events')
      .set('X-Api-Key', apiKey)
      .set('Content-Type', 'application/json')
      .send('{"category":');
    expect(malformed.status).toBe(400);
    const huge = await send({ ...archiveRun('SUCCESS', 0), pad: 'x'.repeat(1_100_000) });
    expect(huge.status).toBe(413);
    // Подія на сотні КБ з великою історією етапів — звичайна.
    expect((await send({ ...archiveRun('SUCCESS', 0), pad: 'x'.repeat(300_000) })).status).toBe(202);
  });

  describe('видача ключа агенту', () => {
    it('агент забирає перевиданий ключ тим самим claim', async () => {
      const reissued = await admin.post(`/api/v1/admin/servers/${SERVER_ID}/reissue`);
      expect((await send(archiveRun('SUCCESS', 0))).status).toBe(401); // старий ключ
      const polled = await poll();
      expect(polled.status).toBe(200);
      expect(polled.body.apiKey).toBe(reissued.body.apiKey);
      expect((await send(archiveRun('SUCCESS', 0), polled.body.apiKey)).status).toBe(202);
    });

    // Credential Manager окремий для кожного облікового запису Windows:
    // ключ, забраний ручним запуском адміністратора, планові завдання
    // (SYSTEM) не бачать і мусять забрати його самі.
    it('у межах вікна ключ доступний повторно навіть після використання', async () => {
      await send(archiveRun('SUCCESS', 0));
      expect((await poll()).body.apiKey).toBe(apiKey);
    });

    it('після відкликання перевиданий ключ за старим claim не видається', async () => {
      await admin.post(`/api/v1/admin/servers/${SERVER_ID}/revoke`);
      await admin.post(`/api/v1/admin/servers/${SERVER_ID}/reissue`);
      expect((await poll()).status).toBe(404);
      expect(repository.getServer(SERVER_ID)?.pending_api_key).toBeNull();
    });

    it('ENROLLMENT_KEY_TTL_MINUTES керує вікном видачі', () => {
      const long = buildTestApp({ enrollmentKeyTtlMinutes: 300 }).repository;
      long.upsertPendingServer({
        id: SERVER_ID, institutionCode: '0', productType: 'LIMS', hostname: 'SRV-01', claim: CLAIM, now: '2026-01-01T00:00:00.000Z',
      });
      long.approveServer(SERVER_ID, 'k', 'h', '2026-01-01T00:00:00.000Z');
      expect(long.readPendingApiKey(SERVER_ID, '2026-01-01T04:59:00.000Z')).toBe('k');
      expect(long.readPendingApiKey(SERVER_ID, '2026-01-01T05:00:00.000Z')).toBeUndefined();
    });
  });
});

describe('TRUST_PROXY_HOPS', () => {
  it('за двома проксі обмежувач входу бачить адресу клієнта, а не TLS-проксі', async () => {
    const { app } = buildTestApp({ trustProxyHops: 2 });
    const login = (client: string) =>
      request(app)
        .post('/api/v1/auth/login')
        .set('X-Forwarded-For', `${client}, 198.51.100.1`)
        .send({ username: 'nobody', password: 'wrong' });
    let last = 0;
    for (let i = 0; i < 8; i += 1) {
      last = (await login('203.0.113.1')).status;
    }
    expect(last).toBe(429);
    expect((await login('203.0.113.2')).status).toBe(401);
  });
});
