import Database from 'better-sqlite3';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { openDb } from './db.js';
import { MIGRATIONS, runMigrations, type Migration } from './migrations.js';
import { NightStore, NightWriter } from './nightStore.js';
import { OperationsRepository } from './repository.js';

const SERVER_ID = '55555555-5555-4555-8555-555555555555';

// Builds a raw, no-migrations-applied DB shaped exactly like the Etap 1
// schema (before users/sessions and before offline_alerted_at existed),
// the way a server that was first deployed on that early code base would
// actually look today. No literal .sqlite3 binary fixture needed —
// constructing it programmatically from the same SQL the old inline
// schema used is simpler to keep in sync.
function buildEtap1ShapeDb(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('journal_mode = WAL');
  db.exec(`
    CREATE TABLE servers (
      id TEXT PRIMARY KEY,
      institution_code TEXT NOT NULL,
      product_type TEXT NOT NULL CHECK (product_type IN ('LIMS', 'VETOFFICE')),
      hostname TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'revoked')) DEFAULT 'pending',
      api_key_hash TEXT,
      pending_api_key TEXT,
      bravo_version TEXT,
      created_at TEXT NOT NULL,
      approved_at TEXT,
      last_seen_at TEXT,
      last_heartbeat_at TEXT
    );

    CREATE TABLE events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      server_id TEXT NOT NULL REFERENCES servers(id),
      category TEXT NOT NULL CHECK (category IN ('backup', 'maintenance', 'health', 'heartbeat')),
      severity TEXT NOT NULL CHECK (severity IN ('SUCCESS', 'WARNING', 'ERROR', 'CRITICAL')),
      payload TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX idx_events_server_created ON events (server_id, created_at);
    CREATE INDEX idx_events_created ON events (created_at);
  `);
  // A real Etap-1-era DB predates the migration runner entirely, so its
  // user_version is still the SQLite default of 0.
  db.exec('INSERT INTO servers (id, institution_code, product_type, hostname, status, created_at) VALUES '
    + `('${SERVER_ID}', '01234567', 'LIMS', 'HOUSE-LIMS-01', 'approved', '2024-01-01T00:00:00.000Z')`);
  db.exec(`INSERT INTO events (server_id, category, severity, payload, created_at) VALUES
    ('${SERVER_ID}', 'backup', 'SUCCESS', '{"message":"pre-migration event"}', '2024-01-01T00:00:00.000Z')`);
  return db;
}

function tableColumns(db: Database.Database, table: string): string[] {
  return (db.pragma(`table_info(${table})`) as Array<{ name: string }>).map((c) => c.name);
}

function tableNames(db: Database.Database): string[] {
  return (
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as Array<{
      name: string;
    }>
  ).map((r) => r.name);
}

const LATEST_TABLES = [
  'acknowledgements',
  'admin_actions',
  'alert_channels',
  'alert_group_tags',
  'alert_groups',
  'backup_nights',
  'case_notes',
  'channel_slots',
  'enrollment_codes',
  'events',
  'institution_contacts',
  'institution_tags',
  'night_recounts',
  'notification_deliveries',
  'notifications',
  'offline_alerts',
  'server_passports',
  'servers',
  'sessions',
  'stream_nights',
  'tags',
  'users',
];

describe('runMigrations — upgrading an old-shape DB', () => {
  it('brings a pre-Etap-3/4 DB up to the latest schema without losing existing rows', () => {
    const db = buildEtap1ShapeDb();
    expect(db.pragma('user_version', { simple: true })).toBe(0);

    runMigrations(db);

    expect(db.pragma('user_version', { simple: true })).toBe(MIGRATIONS[MIGRATIONS.length - 1].version);
    expect(tableNames(db).sort()).toEqual(LATEST_TABLES);
    expect(tableColumns(db, 'servers')).not.toContain('offline_alerted_at');
    expect(tableColumns(db, 'servers')).toContain('enrollment_claim_hash');
    expect(tableColumns(db, 'servers')).toContain('key_issue_until');
    expect(tableColumns(db, 'servers')).not.toContain('pending_api_key');

    // Pre-existing data survived the upgrade untouched.
    const server = db.prepare('SELECT * FROM servers WHERE id = ?').get(SERVER_ID);
    expect(server).toBeDefined();
    const event = db.prepare('SELECT * FROM events WHERE server_id = ?').get(SERVER_ID) as { payload: string };
    expect(JSON.parse(event.payload).message).toBe('pre-migration event');

    // The composite index from step 4 exists.
    const indexNames = (
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'events'").all() as Array<{
        name: string;
      }>
    ).map((r) => r.name);
    expect(indexNames).toContain('idx_events_server_category_created');

    // The repository layer works against the upgraded DB.
    const repository = new OperationsRepository(db);
    expect(repository.getServer(SERVER_ID)?.hostname).toBe('HOUSE-LIMS-01');
    repository.insertEvent({
      serverId: SERVER_ID,
      category: 'maintenance',
      severity: 'SUCCESS',
      payload: { message: 'post-migration event' },
      now: '2026-01-01T00:00:00.000Z',
    });
    expect(repository.listRecentEvents(SERVER_ID, 10)).toHaveLength(2);
    const user = repository.createUser({
      id: '66666666-6666-4666-8666-666666666666',
      username: 'operator',
      passwordHash: 'hash',
      role: 'admin',
      now: '2026-01-01T00:00:00.000Z',
    });
    expect(repository.getUserByUsername('operator')?.id).toBe(user.id);

    db.close();
  });

  it('running migrations a second time immediately after the full old-shape upgrade is a clean no-op', () => {
    const db = buildEtap1ShapeDb();
    runMigrations(db);
    const versionAfterFirst = db.pragma('user_version', { simple: true });
    const columnsAfterFirst = tableColumns(db, 'servers');

    expect(() => runMigrations(db)).not.toThrow();

    expect(db.pragma('user_version', { simple: true })).toBe(versionAfterFirst);
    expect(tableColumns(db, 'servers')).toEqual(columnsAfterFirst);
    expect(tableNames(db).sort()).toEqual(LATEST_TABLES);
    // Pre-existing data still intact after the redundant second run.
    const server = db.prepare('SELECT hostname FROM servers WHERE id = ?').get(SERVER_ID) as { hostname: string };
    expect(server.hostname).toBe('HOUSE-LIMS-01');

    db.close();
  });
});

describe('runMigrations — fresh empty DB', () => {
  it('migrates a brand new file to the latest schema and works end to end', () => {
    const db = openDb(':memory:');
    expect(db.pragma('user_version', { simple: true })).toBe(MIGRATIONS[MIGRATIONS.length - 1].version);

    const repository = new OperationsRepository(db);
    const result = repository.upsertPendingServer({
      id: SERVER_ID,
      institutionCode: '01234567',
      productType: 'VETOFFICE',
      hostname: 'HOUSE-VET-01',
      claim: 'test-claim',
      now: '2026-01-01T00:00:00.000Z',
    });
    expect(result.outcome).toBe('created');
    expect(result.server.status).toBe('pending');
    repository.insertEvent({
      serverId: SERVER_ID,
      category: 'health',
      severity: 'WARNING',
      payload: { message: 'fresh db event' },
      now: '2026-01-01T00:00:00.000Z',
    });
    expect(repository.listRecentEvents(SERVER_ID, 10)).toHaveLength(1);
  });
});

describe('runMigrations — idempotency', () => {
  it('running twice in a row does not error or double-apply', () => {
    const db = openDb(':memory:');
    const versionAfterFirst = db.pragma('user_version', { simple: true });

    expect(() => runMigrations(db)).not.toThrow();

    expect(db.pragma('user_version', { simple: true })).toBe(versionAfterFirst);
    // No duplicate index/table creation errors, and only one copy of
    // each table exists (sqlite_master would contain duplicates or the
    // second run would have thrown on CREATE TABLE without IF NOT
    // EXISTS if steps had re-run).
    expect(tableNames(db).sort()).toEqual(LATEST_TABLES);
  });
});

describe('runMigrations — відкриті ключі', () => {
  const throughV9 = MIGRATIONS.filter((m) => m.version <= 9);

  it('стирає відкриті ключі, зокрема з файла бази, і лишає вікно видачі тим, хто його мав', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ops-migration-'));
    const file = path.join(dir, 'db.sqlite3');
    try {
      const db = new Database(file);
      runMigrations(db, throughV9);
      const insert = db.prepare(
        `INSERT INTO servers (id, institution_code, product_type, hostname, status, created_at, api_key_hash, pending_api_key, pending_api_key_expires_at)
         VALUES (?, '00000000', 'LIMS', ?, 'approved', '2026-01-01T00:00:00.000Z', 'hash', ?, ?)`,
      );
      insert.run('a', 'SRV-01', 'bop_plaintext-in-window', '2026-01-01T00:05:00.000Z');
      insert.run('b', 'SRV-02', null, null);

      runMigrations(db);

      const repository = new OperationsRepository(db);
      expect(repository.getServer('a')).toMatchObject({ api_key_hash: 'hash', key_issue_until: '2026-01-01T00:05:00.000Z' });
      expect(repository.getServer('b')).toMatchObject({ api_key_hash: 'hash', key_issue_until: null });
      expect(tableColumns(db, 'servers').filter((name) => name.startsWith('pending_'))).toEqual([]);
      db.close();
      expect(readFileSync(file).includes('bop_plaintext-in-window')).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('перебудова events зберігає рядки, id та індекси', () => {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db, MIGRATIONS.filter((m) => m.version <= 11));
    db.exec(`
      INSERT INTO servers (id, institution_code, product_type, hostname, status, created_at) VALUES ('a', '0', 'LIMS', 'SRV-01', 'approved', 'x');
      INSERT INTO events (id, server_id, category, severity, payload, created_at, event_id, occurred_at, stream)
        VALUES (7, 'a', 'backup', 'SUCCESS', '{}', 'c', 'e', 'o', 'backup');
    `);
    const indexes = () => db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'events' ORDER BY name").all();
    const rows = db.prepare('SELECT * FROM events').all();
    const before = indexes();
    runMigrations(db);
    expect(db.prepare('SELECT * FROM events').all()).toEqual(rows);
    // Міграція 18 додає свої індекси, жодного не прибирає.
    expect(indexes()).toEqual(expect.arrayContaining(before));
    expect(db.pragma('foreign_key_check')).toEqual([]);
  });

  it('ключ без терміну дії (схема до міграції 5) не відкриває видачу', () => {
    const db = buildEtap1ShapeDb();
    db.exec(`UPDATE servers SET pending_api_key = 'legacy' WHERE id = '${SERVER_ID}'`);
    runMigrations(db);
    expect(new OperationsRepository(db).getServer(SERVER_ID)?.key_issue_until).toBeNull();
  });
});

describe('runMigrations — Wave-2 C2: fail closed on a newer-than-supported schema version', () => {
  it('throws immediately and applies no steps when user_version exceeds the latest known migration', () => {
    const db = openDb(':memory:');
    const latest = MIGRATIONS[MIGRATIONS.length - 1].version;
    db.pragma(`user_version = ${latest + 1}`);

    expect(() => runMigrations(db)).toThrow(
      new RegExp(`Database schema version ${latest + 1} is newer than supported version ${latest}. Refusing to start\\.`),
    );
    // Version untouched by the failed attempt (not further bumped, not
    // reset) and no migration steps ran (nothing to check for change here
    // since every step is idempotent, but the version itself must stay
    // exactly what it was).
    expect(db.pragma('user_version', { simple: true })).toBe(latest + 1);
  });
});

describe('runMigrations — failure safety', () => {
  it('stops at the failing step, does not bump user_version, and does not apply later steps', () => {
    const db = new Database(':memory:');
    const boom: Migration = {
      version: 1,
      description: 'always fails',
      up: () => {
        throw new Error('simulated migration failure');
      },
    };
    const neverReached: Migration = {
      version: 2,
      description: 'should never run',
      up: (d) => {
        d.exec('CREATE TABLE should_not_exist (id INTEGER)');
      },
    };

    expect(() => runMigrations(db, [boom, neverReached])).toThrow(/simulated migration failure/);
    expect(db.pragma('user_version', { simple: true })).toBe(0);
    expect(tableNames(db)).toEqual([]);
  });

  it('leaves partial DDL from the failing step itself rolled back', () => {
    const db = new Database(':memory:');
    const partiallyFails: Migration = {
      version: 1,
      description: 'creates a table then fails before commit',
      up: (d) => {
        d.exec('CREATE TABLE partial (id INTEGER)');
        throw new Error('boom after DDL');
      },
    };

    expect(() => runMigrations(db, [partiallyFails])).toThrow(/boom after DDL/);
    expect(db.pragma('user_version', { simple: true })).toBe(0);
    // The CREATE TABLE from within the same failed transaction was
    // rolled back — SQLite's transactional DDL guarantee.
    expect(tableNames(db)).toEqual([]);
  });
});

describe('migration 9: event streams and last successful backup', () => {
  it('backfills existing rows and keeps their data', () => {
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.filter((m) => m.version <= 8));
    db.exec(`INSERT INTO servers (id, institution_code, product_type, hostname, status, created_at)
             VALUES ('${SERVER_ID}', '00000000', 'LIMS', 'SRV-01', 'approved', '2026-01-01T00:00:00.000Z')`);
    const insert = db.prepare(
      'INSERT INTO events (server_id, category, severity, payload, created_at, occurred_at) VALUES (?, ?, ?, ?, ?, ?)',
    );
    const complete = JSON.stringify({ message: 'ok', component: 'Archive', details: { status: 'COMPLETE' } });
    insert.run(SERVER_ID, 'backup', 'SUCCESS', complete, '2026-01-02T01:00:00.000Z', '2026-01-02T00:00:00.1234567Z');
    insert.run(SERVER_ID, 'backup', 'SUCCESS', complete, '2026-01-03T01:00:00.000Z', null);
    insert.run(SERVER_ID, 'backup', 'SUCCESS', JSON.stringify({ message: 's', details: { syncBaza: true } }), '2026-01-04T01:00:00.000Z', null);
    insert.run(SERVER_ID, 'health', 'SUCCESS', 'not json', '2026-01-04T02:00:00.000Z', null);

    runMigrations(db);

    expect(db.prepare('SELECT stream FROM events ORDER BY id').pluck().all()).toEqual(['backup', 'backup', 'baza_sync', 'health']);
    expect(new OperationsRepository(db).getServer(SERVER_ID)?.last_backup_ok_at).toBe('2026-01-03T01:00:00.000Z');
  });

  it('serves the latest-event lookup from the new index, without a sort', () => {
    const db = openDb(':memory:');
    const plan = db
      .prepare(
        `EXPLAIN QUERY PLAN SELECT id FROM events WHERE server_id = ? AND stream = ?
         ORDER BY COALESCE(occurred_at, created_at) DESC, created_at DESC, id DESC LIMIT 1`,
      )
      .all('x', 'backup') as Array<{ detail: string }>;
    const details = plan.map((row) => row.detail).join(' | ');
    expect(details).toContain('idx_events_server_stream_time');
    expect(details).not.toContain('TEMP B-TREE');
  });
});

it('міграція 17: дані версії 16 на місці, наявні сервери без назви закладу й не за кодом', () => {
  const db = buildEtap1ShapeDb();
  db.pragma('foreign_keys = ON');
  runMigrations(db, MIGRATIONS.filter((m) => m.version <= 16));
  const before = [db.prepare('SELECT * FROM servers').all(), db.prepare('SELECT * FROM events').all()];
  runMigrations(db);
  const after = [db.prepare('SELECT * FROM servers').all(), db.prepare('SELECT * FROM events').all()];
  expect(after).toMatchObject(before);
  expect(new OperationsRepository(db).getServer(SERVER_ID)).toMatchObject({ institution_name: null, registered_by_code: 0 });
  expect(db.pragma('foreign_key_check')).toEqual([]);
});

describe('міграція 18', () => {
  const START = '2026-01-01T00:00:00.000Z';
  function oldDb(version: 16 | 17): Database.Database {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db, MIGRATIONS.filter((m) => m.version <= version));
    db.exec(`
      INSERT INTO servers (id, institution_code, product_type, hostname, status, created_at, approved_at)
        VALUES ('s1', '90000001', 'LIMS', 'SRV-01', 'approved', '${START}', '${START}');
      INSERT INTO users (id, username, password_hash, role, created_at) VALUES ('u1', 'admin', 'x', 'admin', '${START}');
      INSERT INTO admin_actions (action, server_id, admin_user_id, reason, created_at) VALUES ('approve', 's1', 'u1', 'перше', '${START}');
    `);
    const insert = db.prepare(
      'INSERT INTO events (server_id, category, severity, payload, created_at, occurred_at, stream) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    const add = (stream: string, severity: string, payload: unknown, at: string) =>
      insert.run('s1', stream, severity, typeof payload === 'string' ? payload : JSON.stringify(payload), at, at, stream);
    const run = (generationId: string, status: string) => ({
      message: 'm', component: 'Archive',
      details: { generationId, status, exitCode: status === 'COMPLETE' ? 0 : 40, publishedComponentCount: 3, enabledComponentCount: 3, durationMs: 60_000 },
    });
    // Порядок id не збігається з порядком часу.
    add('backup', 'SUCCESS', run('20260113_230000', 'COMPLETE'), '2026-01-13T21:10:00.000Z');
    add('backup', 'ERROR', run('20260112_230000', 'FAILED'), '2026-01-12T21:10:00.000Z');
    add('backup', 'SUCCESS', run('20260113_020000', 'COMPLETE'), '2026-01-13T00:10:00.000Z');
    add('backup', 'SUCCESS', '{"message":"обірв', '2026-01-14T21:10:00.000Z');
    add('backup', 'ERROR', '[1,', '2026-01-15T21:10:00.000Z');
    add('backup', 'SUCCESS', 'null', '2026-01-16T21:10:00.000Z');
    add('maintenance', 'ERROR', '{обірв', '2026-01-13T23:10:00.000Z');
    add('health', 'SUCCESS', { message: 'm' }, 'не час');
    return db;
  }

  it.each([16, 17] as const)('з бази версії %i: дані на місці, ночі заповнено, пошкоджене тіло не заважає', (version) => {
    const db = oldDb(version);
    const events = db.prepare('SELECT * FROM events').all();
    runMigrations(db);
    expect(db.pragma('user_version', { simple: true })).toBe(MIGRATIONS[MIGRATIONS.length - 1].version);
    expect(db.prepare('SELECT * FROM events').all()).toEqual(events);
    expect(db.pragma('foreign_key_check')).toEqual([]);
    const store = new NightStore(db);
    expect(store.backupNights('s1', '2026-01-01', '2026-02-01').map((n) => [n.night, n.outcome, n.attempts])).toEqual([
      ['2026-01-12', 'ok', 2],
      ['2026-01-13', 'ok', 1],
    ]);
    expect(store.streamNights('s1', '2026-01-01', '2026-02-01')).toEqual([{ night: '2026-01-13', stream: 'maintenance', outcome: 'error', duration_ms: null }]);
    const repository = new OperationsRepository(db);
    expect(repository.listAdminActions('s1')).toMatchObject([{ id: 1, action: 'approve', reason: 'перше', institution_code: null }]);
    repository.recordAdminAction({ action: 'contact_update', institutionCode: '90000001', adminUserId: 'u1', now: START });
  });
});

describe('міграція 19', () => {
  it('з версії 18 із даними: ночі з подіями перераховано, решту не зачеплено', () => {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db, MIGRATIONS.filter((m) => m.version <= 18));
    const START = '2025-12-01T00:00:00.000Z';
    db.exec(`
      INSERT INTO servers (id, institution_code, product_type, hostname, status, created_at, approved_at)
        VALUES ('s1', '90000001', 'LIMS', 'SRV-01', 'approved', '${START}', '${START}'), ('s2', '90000002', 'LIMS', 'SRV-02', 'approved', '${START}', '${START}');
    `);
    const stream = db.prepare('INSERT INTO stream_nights (server_id, night, stream, outcome, at) VALUES (?, ?, ?, ?, ?)');
    const backup = db.prepare(
      "INSERT INTO backup_nights (server_id, night, outcome, finished_at, reason, attempts, updated_at) VALUES ('s1', ?, 'failed', ?, 'архів не пройшов перевірку цілісності (код 41)', 1, ?)",
    );
    const insert = db.prepare('INSERT INTO events (server_id, category, severity, payload, created_at, occurred_at, stream) VALUES (?, ?, ?, ?, ?, ?, ?)');
    const event = (kind: string, severity: string, at: string, details: object) =>
      insert.run('s1', kind, severity, JSON.stringify({ message: 'm', component: kind === 'health' ? 'Health' : 'Archive', details }), at, at, kind);
    const stages = [{ name: 'Керовані служби', status: 'OK' }];
    const quiet = { stages, exitCode: 10, warnCount: 0, errorCount: 0, logWarningCount: 3, toolIntegrityShouldBlock: false };
    // Подій ночі 01-05 уже немає, хоч давніша остання подія іншого потоку
    // лишилася: очищення зберігає останню кожного. Від 01-09 лишилася перевірка
    // стану, а подію копії видалено.
    event('maintenance', 'SUCCESS', '2025-12-20T01:00:00.000Z', {});
    stream.run('s1', '2025-12-19', 'maintenance', 'ok', '2025-12-20T01:00:00.000Z');
    stream.run('s1', '2026-01-09', 'health', 'warning', '2026-01-09T20:00:00.000Z');
    event('health', 'WARNING', '2026-01-09T20:00:00.000Z', quiet);
    backup.run('2026-01-09', '2026-01-09T22:00:00.000Z', START);
    for (const night of ['2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08']) {
      stream.run('s1', night, 'health', 'warning', `${night}T20:00:00.000Z`);
    }
    stream.run('s2', '2026-01-08', 'health', 'warning', '2026-01-08T20:00:00.000Z');
    backup.run('2026-01-05', '2026-01-05T22:00:00.000Z', START);
    backup.run('2026-01-07', '2026-01-07T22:00:00.000Z', START);
    event('health', 'WARNING', '2026-01-06T20:00:00.000Z', quiet);
    event('health', 'WARNING', '2026-01-07T20:00:00.000Z', quiet);
    event('backup', 'ERROR', '2026-01-07T22:00:00.000Z', { status: 'FAILED', exitCode: 41 });
    event('health', 'WARNING', '2026-01-08T20:00:00.000Z', { ...quiet, warnCount: 1 });
    const events = db.prepare('SELECT * FROM events').all();

    runMigrations(db);
    expect(db.pragma('user_version', { simple: true })).toBe(MIGRATIONS[MIGRATIONS.length - 1].version);
    expect(db.prepare('SELECT server_id, night, attempts FROM night_recounts').all()).toEqual([
      { server_id: 's1', night: '2026-01-06', attempts: 0 },
      { server_id: 's1', night: '2026-01-07', attempts: 0 },
      { server_id: 's1', night: '2026-01-08', attempts: 0 },
    ]);
    // Сама міграція ночей не змінює: доти їх видно, як були.
    const store = new NightStore(db);
    expect(store.streamNights('s1', '2026-01-07', '2026-01-07')[0].outcome).toBe('warning');
    expect(new NightWriter(db).recount('2026-01-10T10:00:00.000Z')).toBe(3);
    expect(store.streamNights('s1', '2026-01-01', '2026-02-01').map(({ night, outcome }) => [night, outcome])).toEqual([
      ['2026-01-05', 'warning'], ['2026-01-06', 'ok'], ['2026-01-07', 'ok'], ['2026-01-08', 'warning'], ['2026-01-09', 'warning'],
    ]);
    expect(store.streamNights('s2', '2026-01-08', '2026-01-08')[0].outcome).toBe('warning');
    expect(store.backupNights('s1', '2026-01-01', '2026-02-01').map(({ night, outcome, reason, attempts }) => [night, outcome, reason, attempts])).toEqual([
      ['2026-01-05', 'failed', 'архів не пройшов перевірку цілісності (код 41)', 1],
      ['2026-01-07', 'failed', 'Копія не пройшла перевірку', 1],
      ['2026-01-09', 'failed', 'архів не пройшов перевірку цілісності (код 41)', 1],
    ]);
    expect(db.prepare('SELECT * FROM events').all()).toEqual(events);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  });

  it('числа попереджень читаються за індексом без сортування, пошкоджене тіло не заважає', () => {
    const db = openDb(':memory:');
    db.exec(`
      INSERT INTO servers (id, institution_code, product_type, hostname, status, created_at) VALUES ('s1', '90000001', 'LIMS', 'SRV-01', 'approved', '2026-01-01T00:00:00.000Z');
      INSERT INTO events (server_id, category, severity, payload, created_at, stream) VALUES
        ('s1', 'health', 'WARNING', '{"details":{"logWarningCount":3}}', '2026-01-02T00:00:00.000Z', 'health'),
        ('s1', 'health', 'WARNING', '{обірв', '2026-01-03T00:00:00.000Z', 'health'),
        ('s1', 'health', 'WARNING', '{"details":{"logWarningCount":"9"}}', '2026-01-04T00:00:00.000Z', 'health'),
        ('s1', 'health', 'WARNING', '{"details":{"logWarningCount":4}}', '2026-01-05T00:00:00.000Z', 'health');
    `);
    const prepare = vi.spyOn(db, 'prepare');
    expect(new OperationsRepository(db).listHealthLogWarnings('s1', 52)).toEqual([4, 3]);
    const plan = db.prepare(`EXPLAIN QUERY PLAN ${prepare.mock.calls[0][0]}`).all('s1', 52) as { detail: string }[];
    expect(plan.map(({ detail }) => detail).join(' | ')).toMatch(/^SEARCH events USING INDEX idx_events_health_log \(server_id=\?\)$/);
  });
});

describe('міграція 20', () => {
  it('з версії 19 із даними: лише нові таблиці, решта без змін', () => {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db, MIGRATIONS.filter((m) => m.version <= 19));
    const AT = '2026-01-01T00:00:00.000Z';
    db.exec(`
      INSERT INTO users (id, username, password_hash, role, created_at) VALUES ('u1', 'admin', 'x', 'admin', '${AT}');
      INSERT INTO servers (id, institution_code, product_type, hostname, status, created_at) VALUES ('s1', '90000001', 'LIMS', 'SRV-01', 'approved', '${AT}');
      INSERT INTO tags (id, name, name_key, color, created_at, created_by) VALUES ('t1', 'Північ', 'північ', 0, '${AT}', 'u1');
      INSERT INTO institution_tags (institution_code, tag_id) VALUES ('90000001', 't1');
      INSERT INTO alert_channels (channel, enabled, updated_at, updated_by) VALUES ('discord', 0, '${AT}', 'u1');
      INSERT INTO offline_alerts (server_id, channel, alerted_at) VALUES ('s1', 'telegram', '${AT}'), ('s1', 'monitor-check', '${AT}');
      INSERT INTO channel_slots (channel, set_at, next_at) VALUES ('telegram', '${AT}', '${AT}');
      INSERT INTO notifications (server_id, notification_id, route, severity, title, text, test, occurred_at, created_at)
        VALUES ('s1', 'n1', 'alerts', 'ERROR', 't', 'x', 0, '${AT}', '${AT}');
      INSERT INTO notification_deliveries (notification_id, server_id, channel, status) VALUES (1, 's1', 'telegram', 'pending');
    `);
    const tables = tableNames(db);
    const dump = () => Object.fromEntries(tables.map((table) => [table, db.prepare(`SELECT * FROM ${table}`).all()]));
    const before = dump();
    runMigrations(db, MIGRATIONS.filter((m) => m.version <= 20));
    expect(db.pragma('user_version', { simple: true })).toBe(20);
    expect(dump()).toEqual(before);
    expect(tableNames(db).filter((table) => !tables.includes(table)).sort()).toEqual(['alert_group_tags', 'alert_groups']);
    const repository = new OperationsRepository(db);
    repository.removeAlertGroupLeftovers();
    expect([repository.listAlertGroups(), repository.isAlertChannelEnabled('discord'), repository.isAlertChannelEnabled('telegram')]).toEqual([[], false, true]);
    expect(dump()).toEqual(before);
  });
});

describe('міграція 21', () => {
  it('користувачі лишаються, у кожного — порожні власні налаштування', () => {
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.filter((m) => m.version <= 20));
    db.exec("INSERT INTO users (id, username, password_hash, role, created_at) VALUES ('u1', 'admin', 'x', 'admin', '2026-01-01T00:00:00.000Z')");
    const before = db.prepare('SELECT * FROM users').get() as object;
    runMigrations(db, MIGRATIONS.filter((m) => m.version <= 21));
    expect(db.prepare('SELECT * FROM users').get()).toEqual({ ...before, settings: '{}' });
    expect(new OperationsRepository(db).getUserSettings('u1')).toEqual({});
  });
});
