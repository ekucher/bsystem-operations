import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Express } from 'express';
import { hashSecret } from './crypto.js';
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

  it('невідомий стан служби показує як unknown, а не губить усю подію', async () => {
    const res = await send({
      ...envelope(),
      category: 'health',
      severity: 'SUCCESS',
      payload: { message: 'x', services: [{ Name: 'BRAVO', Status: 'paused' }] },
    });
    expect(res.status).toBe(202);
    expect((await overview()).services.items).toEqual([{ name: 'BRAVO', status: 'unknown' }]);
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

  it('startMode: зберігає відомі значення, невідоме не губить подію', async () => {
    const res = await send({
      ...envelope(),
      category: 'health',
      severity: 'SUCCESS',
      payload: {
        message: 'ok',
        services: [
          { name: 'BRAVO', status: 'running', startMode: 'Automatic' },
          { Name: 'exchangAPI', Status: 'stopped', StartMode: 'Disabled' },
          { name: 'WMI', status: 'stopped', startMode: 'Auto' },
          { name: 'Дивна', status: 'stopped', startMode: 'Boot' },
        ],
      },
    });
    expect(res.status).toBe(202);
    expect((await overview()).services.items).toEqual([
      { name: 'BRAVO', status: 'running', startMode: 'Automatic' },
      { name: 'exchangAPI', status: 'stopped', startMode: 'Disabled' },
      { name: 'WMI', status: 'stopped', startMode: 'Automatic' },
      { name: 'Дивна', status: 'stopped' },
    ]);
  });

  it('exitCode з конверта потрапляє в деталі події, не перекриваючи наявний', async () => {
    const maintenance = { ...envelope(), category: 'maintenance', severity: 'ERROR', payload: { message: 'm', component: 'Maintenance' } };
    expect((await send({ ...maintenance, exitCode: 60 })).status).toBe(202);
    expect((await overview()).latestByCategory.maintenance.payload.details).toEqual({ exitCode: 60 });
    await send({ ...archiveRun('ERROR', 0), exitCode: 1 });
    expect((await overview()).latestByCategory.backup.payload.details.exitCode).toBe(40);
  });

  it('ранній вихід -SyncBAZA з syncBaza=true — це синхронізація, а не збій бекапу', async () => {
    await send(archiveRun('SUCCESS', HOUR));
    await send({
      ...envelope(),
      category: 'backup',
      severity: 'ERROR',
      payload: { message: 'x', component: 'Archive', details: { earlyTermination: true, syncBaza: true, exitCode: 50 } },
    });
    const { latestByCategory } = await overview();
    expect(latestByCategory.backup.severity).toBe('SUCCESS');
    expect(latestByCategory.bazaSync.severity).toBe('ERROR');
  });

  describe('видача ключа агенту', () => {
    const reissue = () => admin.post(`/api/v1/admin/servers/${SERVER_ID}/reissue`);
    const isValid = (key: string) => repository.findApprovedServerByApiKeyHash(hashSecret(key)) !== undefined;

    it('ключа немає ні в базі, ні у відповідях адміністратору', async () => {
      expect(JSON.stringify(db.prepare('SELECT * FROM servers').all())).not.toContain(apiKey);
      expect((await reissue()).body).toEqual({ status: 'approved' });
      expect(JSON.stringify(db.prepare('SELECT * FROM servers').all())).not.toContain('bop_');
    });

    it('втрачена відповідь: повторне опитування дає новий ключ і скасовує попередній', async () => {
      const second = (await poll()).body.apiKey as string;
      expect(second).toBeTruthy();
      expect(second).not.toBe(apiKey);
      expect((await send(archiveRun('SUCCESS', 0), apiKey)).status).toBe(401);
      // Невдала спроба старим ключем видачу не закриває.
      expect((await poll()).body.apiKey).toBeTruthy();
    });

    it('перше використання закриває видачу до reissue', async () => {
      expect((await send(archiveRun('SUCCESS', 0))).status).toBe(202);
      const again = await poll();
      expect(again.status).toBe(200);
      expect(again.body).toEqual({ status: 'approved' });
      expect((await send(archiveRun('SUCCESS', 0))).status).toBe(202);
    });

    it('одночасні опитування: чинним лишається рівно один ключ', async () => {
      const keys = (await Promise.all(Array.from({ length: 10 }, () => poll()))).map((res) => res.body.apiKey as string);
      expect(new Set(keys).size).toBe(10);
      expect(keys.filter(isValid)).toHaveLength(1);
    });

    it('чужий claim ключа не отримує і чинний не скасовує', async () => {
      const other = randomUUID();
      await request(app)
        .post('/api/v1/enroll')
        .set('X-Bootstrap-Secret', 'test-bootstrap-secret')
        .set('X-Enrollment-Claim', 'other-claim')
        .send({ serverId: other, institutionCode: '1', productType: 'LIMS', hostname: 'SRV-02' });
      await admin.post(`/api/v1/admin/servers/${other}/approve`);
      const stolen = await request(app)
        .get(`/api/v1/enroll/${SERVER_ID}`)
        .set('X-Bootstrap-Secret', 'test-bootstrap-secret')
        .set('X-Enrollment-Claim', 'other-claim');
      expect(stolen.status).toBe(404);
      expect(isValid(apiKey)).toBe(true);
      // Те саме на рівні запису, повз перевірку маршруту.
      expect(repository.issueApiKey(SERVER_ID, hashSecret('other-claim'), new Date().toISOString())).toBeUndefined();
    });

    it('reissue одразу скасовує старий ключ; новий агент забирає сам', async () => {
      await send(archiveRun('SUCCESS', 0));
      await reissue();
      expect((await send(archiveRun('SUCCESS', 0))).status).toBe(401);
      const next = (await poll()).body.apiKey as string;
      expect((await send(archiveRun('SUCCESS', 0), next)).status).toBe(202);
    });

    it('revoke закриває видачу, reissue повертає той самий сервер', async () => {
      await admin.post(`/api/v1/admin/servers/${SERVER_ID}/revoke`);
      expect((await poll()).status).toBe(404);
      expect(isValid(apiKey)).toBe(false);
      await reissue();
      const next = (await poll()).body.apiKey as string;
      expect((await send(archiveRun('SUCCESS', 0), next)).status).toBe(202);
    });

    it('сервер без claim перевидати не можна: ключ ніхто не забрав би', async () => {
      db.prepare("UPDATE servers SET status = 'revoked', enrollment_claim_hash = NULL WHERE id = ?").run(SERVER_ID);
      const res = await reissue();
      expect(res.status).toBe(409);
      expect(res.body.error).toBe('enrollment_claim_missing');
      expect(repository.getServer(SERVER_ID)?.status).toBe('revoked');
    });

    it('після закінчення вікна ключ не видається, а виданий раніше діє', async () => {
      db.prepare('UPDATE servers SET key_issue_until = ? WHERE id = ?').run(new Date(Date.now() - 1).toISOString(), SERVER_ID);
      expect((await poll()).body).toEqual({ status: 'approved' });
      expect((await send(archiveRun('SUCCESS', 0))).status).toBe(202);
    });

    it('ENROLLMENT_KEY_WINDOW_HOURS керує вікном', () => {
      const custom = buildTestApp({ enrollmentKeyWindowHours: 2 }).repository;
      custom.upsertPendingServer({
        id: SERVER_ID, institutionCode: '0', productType: 'LIMS', hostname: 'SRV-01', claim: CLAIM, now: '2026-01-01T00:00:00.000Z',
      });
      custom.approveServer(SERVER_ID, '2026-01-01T00:00:00.000Z');
      expect(custom.issueApiKey(SERVER_ID, hashSecret(CLAIM), '2026-01-01T01:59:00.000Z')).toBeTruthy();
      expect(custom.issueApiKey(SERVER_ID, hashSecret(CLAIM), '2026-01-01T02:00:00.000Z')).toBeUndefined();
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
