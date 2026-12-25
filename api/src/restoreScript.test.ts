import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { expect, it } from 'vitest';
import { openDb } from './db.js';
import { EnrollmentCodeStore } from './enrollmentCodes.js';
import { MIGRATIONS, runMigrations } from './migrations.js';
import { OperationsRepository } from './repository.js';
import { createTestUser } from './testUtils.js';

const here = path.dirname(fileURLToPath(import.meta.url));

// Виконує саме той крок restore.sh, який готує копію до запуску; решту
// скрипта перевіряє CI (docker-restore).
function prepare(file: string): void {
  const script = readFileSync(path.join(here, '..', '..', 'deploy', 'restore.sh'), 'utf-8');
  const steps = [...script.matchAll(/in_data node -e '([^']*)'/g)].map((match) => match[1]);
  expect(steps).toHaveLength(2);
  for (const step of steps) {
    execFileSync(process.execPath, ['-e', step, file], { cwd: path.join(here, '..') });
  }
}

it('restore.sh скасовує коди з копії', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ops-restore-'));
  const file = path.join(dir, 'db.sqlite3');
  let db = openDb(file);
  const repository = new OperationsRepository(db);
  const admin = await createTestUser(repository, 'admin', 'test-password');
  const issue = () =>
    new EnrollmentCodeStore(db, repository).issue({
      institutionName: 'Заклад', institutionCode: '0', productType: 'LIMS', serverId: null, adminUserId: admin.id, now: new Date(),
    }).code;
  const input = { claim: 'claim-claim-claim-claim', hostname: 'h', now: new Date().toISOString() };
  const [used, unused] = [issue(), issue()];
  const register = (code: string, serverId: string) =>
    new EnrollmentCodeStore(db, new OperationsRepository(db)).register({ ...input, code, serverId }).ok;
  expect(register(used, '11111111-1111-4111-8111-111111111111')).toBe(true);
  db.close();
  prepare(file);
  db = openDb(file);
  expect(register(unused, '22222222-2222-4222-8222-222222222222')).toBe(false);
  expect(register(used, '11111111-1111-4111-8111-111111111111')).toBe(false);
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

it('restore.sh приймає й копію до міграції 17, де кодів ще немає', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ops-restore-'));
  const file = path.join(dir, 'db.sqlite3');
  for (const version of [15, 16]) {
    const db = new Database(file);
    runMigrations(db, MIGRATIONS.filter((migration) => migration.version <= version));
    db.close();
    prepare(file);
  }
  rmSync(dir, { recursive: true, force: true });
});
