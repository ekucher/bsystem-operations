import { randomUUID } from 'node:crypto';
import type { Express } from 'express';
import { createApp } from './app.js';
import { createIngestApp } from './ingestApp.js';
import type { AppConfig } from './config.js';
import { hashPassword, hashSecret } from './crypto.js';
import { openDb, type Db } from './db.js';
import { MonitorState } from './monitorState.js';
import { OperationsRepository, type UserRow } from './repository.js';
import type { UserRole } from './schemas.js';

export async function createTestUser(
  repository: OperationsRepository,
  username: string,
  password: string,
  role: UserRole = 'admin',
): Promise<UserRow> {
  return repository.createUser({
    id: randomUUID(),
    username,
    passwordHash: await hashPassword(password),
    role,
    now: new Date().toISOString(),
  });
}

export function buildTestApp(
  overrides: Partial<AppConfig> = {},
): { app: Express; ingest: Express; repository: OperationsRepository; db: Db; config: AppConfig; monitor: MonitorState } {
  const config: AppConfig = {
    port: 0,
    dbPath: ':memory:',
    bootstrapSecret: 'test-bootstrap-secret',
    eventRetentionDays: 90,
    heartbeatMissedThreshold: 2,
    sessionTtlHours: 24,
    cookieSecure: false,
    heartbeatExpectedIntervalMinutes: 60,
    backupOverdueHours: 30,
    workingHoursOfflineHours: 80,
    workingHoursBackupOverdueHours: 80,
    enrollmentKeyWindowHours: 24,
    trustProxyHops: 1,
    alertTargets: {},
    alertGroupWebhooks: [],
    ingestPort: undefined,
    publicUrl: undefined,
    notificationRetentionDays: 30,
    offlineCheckIntervalMinutes: 5,
    gitSha: 'test-sha',
    ...overrides,
  };
  const db = openDb(config.dbPath);
  const repository = new OperationsRepository(
    db,
    config.enrollmentKeyWindowHours * 3_600_000,
    config.heartbeatExpectedIntervalMinutes * config.heartbeatMissedThreshold * 60_000,
    config.eventRetentionDays,
  );
  const monitor = new MonitorState();
  return {
    app: createApp(repository, config, db, monitor),
    ingest: createIngestApp(repository, config, db, monitor),
    repository,
    db,
    config,
    monitor,
  };
}

// Підтверджений сервер із чинним ключем.
export function addApprovedServer(
  repository: OperationsRepository,
  hostname = 'SRV-01',
  now = new Date().toISOString(),
): { id: string; apiKey: string } {
  const id = randomUUID();
  repository.upsertPendingServer({ id, institutionCode: '00000000', productType: 'LIMS', hostname, claim: 'claim', now });
  repository.approveServer(id, now);
  return { id, apiKey: repository.issueApiKey(id, hashSecret('claim'), now)! };
}
