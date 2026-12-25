import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from '../crypto.js';
import { openDb } from '../db.js';
import { OperationsRepository } from '../repository.js';
import { buildTestApp, createTestUser } from '../testUtils.js';
import { runUserCommand } from './userCommands.js';

async function run(repository: OperationsRepository, argv: string[], password = 'a-new-long-password') {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runUserCommand(argv, repository, {
    readPassword: async () => password,
    out: (line) => out.push(line),
    err: (line) => err.push(line),
  });
  return { code, out, err };
}

async function signedIn() {
  const { app, repository } = buildTestApp();
  await createTestUser(repository, 'admin', 'correct-password');
  await createTestUser(repository, 'viewer', 'viewer-password', 'viewer');
  const agent = request.agent(app);
  await agent.post('/api/v1/auth/login').send({ username: 'viewer', password: 'viewer-password' }).expect(200);
  return { app, repository, agent };
}

describe('manage-user', () => {
  it('disable: завершує сесії й забороняє вхід; set-password вмикає знову', async () => {
    const { app, repository, agent } = await signedIn();
    const login = (password: string) => request(app).post('/api/v1/auth/login').send({ username: 'viewer', password });

    expect((await run(repository, ['disable', 'viewer'])).code).toBe(0);
    expect((await agent.get('/api/v1/auth/me')).status).toBe(401);
    expect((await login('viewer-password')).status).toBe(401);
    expect((await run(repository, ['list'])).out).toEqual(['admin\tadmin\tactive', 'viewer\tviewer\tdisabled']);

    expect((await run(repository, ['set-password', 'viewer'])).code).toBe(0);
    expect((await login('a-new-long-password')).status).toBe(200);
  });

  it('set-password: завершує сесії, старий пароль не діє', async () => {
    const { repository, agent } = await signedIn();
    expect((await run(repository, ['set-password', 'viewer'])).code).toBe(0);
    expect((await agent.get('/api/v1/auth/me')).status).toBe(401);
    const hash = repository.getUserByUsername('viewer')!.password_hash;
    expect(await verifyPassword('viewer-password', hash)).toBe(false);
  });

  it('вхід зі старим паролем, розпочатий до його зміни, не створює сесії', async () => {
    const { app, repository } = await signedIn();
    const newHash = await hashPassword('a-new-long-password');
    const lookup = repository.getUserByUsername.bind(repository);
    repository.getUserByUsername = (username) => {
      const user = lookup(username);
      repository.setUserPassword(user!.id, newHash);
      return user;
    };
    const res = await request(app).post('/api/v1/auth/login').send({ username: 'viewer', password: 'viewer-password' });
    expect(res.status).toBe(401);
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('чинна сесія вимкненого запису не діє навіть без видалення', async () => {
    const { repository, agent } = await signedIn();
    const user = repository.getUserByUsername('viewer')!;
    repository.disableUser(user.id, new Date().toISOString());
    repository.createSession({
      tokenHash: 'late',
      userId: user.id,
      now: new Date().toISOString(),
      expiresAt: '2999-01-01T00:00:00.000Z',
    });
    expect(repository.getSessionByTokenHash('late', new Date().toISOString())).toBeUndefined();
    expect((await agent.get('/api/v1/auth/me')).status).toBe(401);
  });

  it('не вимикає останнього активного адміністратора', async () => {
    const { repository } = await signedIn();
    const result = await run(repository, ['disable', 'admin']);
    expect(result.code).toBe(1);
    expect(repository.getUserByUsername('admin')!.disabled_at).toBeNull();

    await createTestUser(repository, 'second', 'second-password');
    expect((await run(repository, ['disable', 'admin'])).code).toBe(0);
    expect((await run(repository, ['disable', 'second'])).code).toBe(1);
  });

  it('код 1: слабкий пароль, невідомий користувач, пароль аргументом', async () => {
    const { repository } = await signedIn();
    const before = repository.getUserByUsername('viewer')!.password_hash;
    expect((await run(repository, ['set-password', 'viewer'], 'short')).code).toBe(1);
    expect((await run(repository, ['set-password', 'viewer', 'a-new-long-password'])).code).toBe(1);
    expect((await run(repository, ['disable', 'nobody'])).code).toBe(1);
    expect((await run(repository, [])).code).toBe(1);
    expect(repository.getUserByUsername('viewer')!.password_hash).toBe(before);
  });

  it('CLI читає пароль зі stdin', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'manage-user-'));
    try {
      const dbPath = path.join(dir, 'ops.sqlite3');
      const db = openDb(dbPath);
      const repository = new OperationsRepository(db);
      await createTestUser(repository, 'admin', 'correct-password');
      const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
      execFileSync(process.execPath, ['--import', 'tsx', 'src/cli/manage-user.ts', 'set-password', 'admin'], {
        cwd: apiRoot,
        env: { ...process.env, DB_PATH: dbPath, OPERATIONS_BOOTSTRAP_SECRET: '' },
        input: '\uFEFFpiped-long-password\r\n',
        stdio: 'pipe',
      });
      const hash = repository.getUserByUsername('admin')!.password_hash;
      db.close();
      expect(await verifyPassword('piped-long-password', hash)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
