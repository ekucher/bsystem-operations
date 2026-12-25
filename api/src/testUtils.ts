import { randomUUID } from 'node:crypto';
import type { Express } from 'express';
import { createApp } from './app.js';
import type { AppConfig } from './config.js';
import { hashPassword } from './crypto.js';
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
): { app: Express; repository: OperationsRepository; db: Db; config: AppConfig; monitor: MonitorState } {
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
    offlineCheckIntervalMinutes: 5,
    gitSha: 'test-sha',
    ...overrides,
  };
  const db = openDb(config.dbPath);
  const repository = new OperationsRepository(
    db,
    config.enrollmentKeyWindowHours * 3_600_000,
    config.heartbeatExpectedIntervalMinutes * config.heartbeatMissedThreshold * 60_000,
  );
  const monitor = new MonitorState();
  return { app: createApp(repository, config, db, monitor), repository, db, config, monitor };
}
