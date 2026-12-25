import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LoginAttemptLimiter } from './auth.js';
import { ConfigError, loadConfig } from './config.js';
import { openDb } from './db.js';
import { sendAlert } from './alertChannels.js';
import { computeOfflineTransitions } from './offlineMonitor.js';
import { OperationsRepository } from './repository.js';
import { EnrollRequest, LoginRequest, ReissueRequest, RevokeRequest } from './schemas.js';
import { connectionState, isBackupOverdue } from './serverStatus.js';
import { buildTestApp, createTestUser } from './testUtils.js';

const CONFIG = {
  heartbeatExpectedIntervalMinutes: 60,
  heartbeatMissedThreshold: 2,
  backupOverdueHours: 30,
  workingHoursOfflineHours: 80,
  workingHoursBackupOverdueHours: 80,
};
const NOW = new Date('2026-06-20T12:00:00.000Z');
const hoursAgo = (hours: number): string => new Date(NOW.getTime() - hours * 3_600_000).toISOString();

function enroll(repository: OperationsRepository, productType: 'LIMS' | 'VETOFFICE' = 'LIMS', id: string = randomUUID()) {
  repository.upsertPendingServer({
    id,
    institutionCode: '01234567',
    productType,
    hostname: 'HOST-1',
    claim: 'test-claim',
    now: hoursAgo(1000),
  });
  return id;
}

describe('перевидача ключа не є сигналом сервера', () => {
  it('не робить мовчазний сервер online, не шле «знову онлайн» і не скидає прострочення бекапу', () => {
    const repository = new OperationsRepository(openDb(':memory:'));
    const id = enroll(repository);
    repository.approveServer(id, hoursAgo(500));
    repository.markOfflineAlerted('discord', id, hoursAgo(400));
    repository.reissueApiKey(id, hoursAgo(0));

    const server = repository.getServer(id)!;
    expect(server.approved_at).toBe(hoursAgo(500));
    expect(connectionState(server, NOW, CONFIG)).toBe('offline');
    expect(isBackupOverdue(server, NOW, CONFIG)).toBe(true);
    expect(computeOfflineTransitions([server], repository.listOfflineAlerts('discord'), NOW, CONFIG)).toEqual([]);
  });

  it('«знову онлайн» — лише коли сигнал пізніший за сповіщення', () => {
    const repository = new OperationsRepository(openDb(':memory:'));
    const id = enroll(repository);
    repository.approveServer(id, hoursAgo(1));
    repository.markOfflineAlerted('discord', id, hoursAgo(0.5));
    expect(computeOfflineTransitions([repository.getServer(id)!], repository.listOfflineAlerts('discord'), NOW, CONFIG)).toEqual([]);
    repository.touchLastSeen(id, hoursAgo(0.1));
    expect(computeOfflineTransitions([repository.getServer(id)!], repository.listOfflineAlerts('discord'), NOW, CONFIG)).toMatchObject([{ kind: 'recovered' }]);
  });
});

describe('сервер робочого часу після ввімкнення', () => {
  it('під час наздоганяння діє довший поріг, а не «ніколи не прострочений»', () => {
    const repository = new OperationsRepository(openDb(':memory:'));
    const id = enroll(repository);
    repository.approveServer(id, hoursAgo(1000));
    const base = {
      ...repository.getServer(id)!,
      server_profile: 'working-hours',
      last_seen_at: hoursAgo(0),
      online_since: hoursAgo(0.2),
    };
    expect(isBackupOverdue({ ...base, last_backup_ok_at: hoursAgo(100) }, NOW, CONFIG)).toBe(true);
    expect(isBackupOverdue({ ...base, last_backup_ok_at: hoursAgo(50) }, NOW, CONFIG)).toBe(false);
  });
});

describe('ретенція', () => {
  it('лишає останню подію кожного потоку кожного сервера', () => {
    const repository = new OperationsRepository(openDb(':memory:'));
    const first = enroll(repository);
    const second = enroll(repository);
    const add = (serverId: string, category: string, message: string, days: number) =>
      repository.insertEvent({
        serverId,
        category,
        severity: 'ERROR',
        payload: { message },
        now: hoursAgo(days * 24),
      });
    add(first, 'backup', 'first-backup-superseded', 200);
    add(first, 'backup', 'first-backup-latest', 150);
    add(first, 'health', 'first-health', 180);
    add(second, 'backup', 'second-backup', 190);

    expect(repository.deleteEventsOlderThan(hoursAgo(90 * 24))).toBe(1);
    const left = [first, second].flatMap((id) =>
      repository.listRecentEvents(id, 10).map((row) => (JSON.parse(row.payload) as { message: string }).message),
    );
    expect(left.sort()).toEqual(['first-backup-latest', 'first-health', 'second-backup']);
  });
});

describe('повторна заявка pending', () => {
  it('оновлює product_type', () => {
    const repository = new OperationsRepository(openDb(':memory:'));
    const id = enroll(repository, 'LIMS');
    enroll(repository, 'VETOFFICE', id);
    expect(repository.getServer(id)!.product_type).toBe('VETOFFICE');
  });
});

describe('обмежувач невдалих входів', () => {
  it('не обходиться паралельними запитами', async () => {
    const { app, repository } = buildTestApp();
    await createTestUser(repository, 'admin', 'correct-password');
    const responses = await Promise.all(
      Array.from({ length: 20 }, () =>
        request(app).post('/api/v1/auth/login').send({ username: 'admin', password: 'wrong' }),
      ),
    );
    expect(responses.filter((res) => res.status === 401)).toHaveLength(6);
    expect(responses.filter((res) => res.status === 429)).toHaveLength(14);
  });

  it('успішні входи не накопичуються в лічильнику IP', async () => {
    const { app, repository } = buildTestApp();
    await createTestUser(repository, 'admin', 'correct-password');
    for (let i = 0; i < 35; i++) {
      const res = await request(app).post('/api/v1/auth/login').send({ username: 'admin', password: 'correct-password' });
      expect(res.status).toBe(200);
    }
  }, 30_000);

  it('зняття резерву прибирає і виставлене ним блокування', () => {
    const limiter = new LoginAttemptLimiter(1, 1000, () => 0);
    limiter.reserve('a', 'ip');
    const release = limiter.reserve('a', 'ip');
    expect(limiter.msUntilAllowed('a', 'ip')).toBe(1000);
    release();
    expect(limiter.msUntilAllowed('a', 'ip')).toBe(0);
  });
});

describe('OPERATIONS_BOOTSTRAP_SECRET', () => {
  it.each(['change-me', 'x'.repeat(31)])('відхиляє %s', (secret) => {
    expect(() => loadConfig({ OPERATIONS_BOOTSTRAP_SECRET: secret })).toThrow(ConfigError);
    expect(() => loadConfig({ OPERATIONS_BOOTSTRAP_SECRET: secret })).toThrow(/OPERATIONS_BOOTSTRAP_SECRET.*openssl/);
  });

  it('приймає 32 символи', () => {
    expect(loadConfig({ OPERATIONS_BOOTSTRAP_SECRET: 'x'.repeat(32) }).bootstrapSecret).toHaveLength(32);
  });
});

describe('межі довжини', () => {
  const enrollBody = { serverId: randomUUID(), institutionCode: '01234567', productType: 'LIMS', hostname: 'h' };

  it('приймає 255 і відхиляє 256 символів hostname, institutionCode, username', () => {
    for (const field of ['hostname', 'institutionCode']) {
      expect(EnrollRequest.safeParse({ ...enrollBody, [field]: 'a'.repeat(255) }).success).toBe(true);
      expect(EnrollRequest.safeParse({ ...enrollBody, [field]: 'a'.repeat(256) }).success).toBe(false);
    }
    expect(LoginRequest.safeParse({ username: 'a'.repeat(256), password: 'p' }).success).toBe(false);
  });

  it('обмежує reason тисячею символів', () => {
    for (const schema of [RevokeRequest, ReissueRequest]) {
      expect(schema.safeParse({ reason: 'a'.repeat(1000) }).success).toBe(true);
      expect(schema.safeParse({ reason: 'a'.repeat(1001) }).success).toBe(false);
    }
  });
});

describe('повідомлення Discord', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('обрізається до 2000 символів без розрізаної сурогатної пари', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    await sendAlert('discord', { discord: { url: 'https://example.invalid/hook' } }, `${'a'.repeat(1998)}😀${'b'.repeat(100)}`);
    const { content } = JSON.parse((fetchMock.mock.calls[0][1] as { body: string }).body) as { content: string };
    expect(content).toBe(`${'a'.repeat(1998)}…`);
  });
});

describe('запізніла подія з черги агента', () => {
  it('доводить зв\'язок, але не повертає старі версію та профіль', () => {
    const repository = new OperationsRepository(openDb(':memory:'));
    const id = enroll(repository);
    repository.approveServer(id, hoursAgo(500));
    repository.touchHeartbeat(id, hoursAgo(1), { bravoVersion: '5.3.0', serverProfile: 'always-on' });
    repository.touchLastSeen(id, hoursAgo(0), { bravoVersion: '5.2.7', serverProfile: 'working-hours' }, hoursAgo(30));
    expect(repository.getServer(id)).toMatchObject({
      last_seen_at: hoursAgo(0),
      bravo_version: '5.3.0',
      server_profile: 'always-on',
    });

    repository.touchHeartbeat(id, NOW.toISOString(), { bravoVersion: '5.3.1', serverProfile: 'working-hours' });
    expect(repository.getServer(id)).toMatchObject({ bravo_version: '5.3.1', server_profile: 'working-hours' });
  });

  it('heartbeat без версії чи профілю не блокує їх із запізнілої події', () => {
    const repository = new OperationsRepository(openDb(':memory:'));
    const id = enroll(repository);
    repository.approveServer(id, hoursAgo(500));
    repository.touchHeartbeat(id, hoursAgo(1), { bravoVersion: '5.3.0' });
    repository.touchHeartbeat(id, hoursAgo(0));
    repository.touchLastSeen(id, hoursAgo(0), { bravoVersion: '5.2.7', serverProfile: 'working-hours' }, hoursAgo(2));
    expect(repository.getServer(id)).toMatchObject({ bravo_version: '5.3.0', server_profile: 'working-hours' });
  });
});
