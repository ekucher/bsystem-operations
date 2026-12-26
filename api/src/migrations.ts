import type { Db } from './db.js';
import { classifyEvent, eventTime, isSuccessfulBackup } from './eventStream.js';
import { NightWriter, toNightEvent, type StoredEvent } from './nightStore.js';
import type { EventCategory, EventPayload, Severity } from './schemas.js';

// Versioned migrations keyed off SQLite's built-in `PRAGMA user_version`
// (a single integer stored in the DB file header — no extra bookkeeping
// table needed at this project's scale). Each step is a small, ordered,
// idempotent-by-construction (via user_version gating, not `IF NOT
// EXISTS`) unit of schema change. This replaces the previous
// `CREATE TABLE IF NOT EXISTS`-as-the-only-upgrade-mechanism pattern,
// which could never express "add a column to an existing table" and
// silently no-op'd on any DB that already had the tables from an older
// shape.
export interface Migration {
  version: number;
  description: string;
  up: (db: Db) => void;
}

// Each step reproduces exactly the schema change a real historical
// commit made to the old inline `SCHEMA` string in db.ts (see git log on
// that file): 11414ca (Etap 1 base tables), 7057a9f (Etap 3 accounts),
// 0714491 (Etap 4 offline-alert marker). Step 4 is new (see C6 in the
// hardening task) and is not tied to a past commit.
// Steps 1, 2 and 4 use `IF NOT EXISTS` / a pre-check (step 3) even though
// C1 replaces "IF NOT EXISTS as the only upgrade mechanism" — this is not
// a contradiction: every server deployed before this migration runner
// existed ran the OLD inline `CREATE TABLE IF NOT EXISTS` script on every
// startup, so its real on-disk schema can already match any of these
// steps while `user_version` is still 0 (SQLite's default for a DB that
// predates any `PRAGMA user_version` write). Without the guards, step 1
// would fail with "table servers already exists" on every single
// pre-existing production DB the very first time this code ships. The
// guards only run once — after a DB is stamped at the latest version,
// later migrations added going forward do not need them (a genuinely
// new step targets a schema shape that cannot already exist).
export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    description: 'Etap 1: base servers + events tables',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS servers (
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

        CREATE TABLE IF NOT EXISTS events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          server_id TEXT NOT NULL REFERENCES servers(id),
          category TEXT NOT NULL CHECK (category IN ('backup', 'maintenance', 'health', 'heartbeat')),
          severity TEXT NOT NULL CHECK (severity IN ('SUCCESS', 'WARNING', 'ERROR', 'CRITICAL')),
          payload TEXT NOT NULL,
          created_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_events_server_created ON events (server_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_events_created ON events (created_at);
      `);
    },
  },
  {
    version: 2,
    description: 'Etap 3: local accounts (users, sessions)',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS users (
          id TEXT PRIMARY KEY,
          username TEXT NOT NULL UNIQUE,
          password_hash TEXT NOT NULL,
          role TEXT NOT NULL CHECK (role IN ('admin', 'viewer')),
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS sessions (
          token_hash TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id),
          created_at TEXT NOT NULL,
          expires_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions (expires_at);
      `);
    },
  },
  {
    version: 3,
    description: 'Etap 4: offline-alert dedup marker on servers',
    up: (db) => {
      // Plain ALTER TABLE ADD COLUMN has no "IF NOT EXISTS" form in
      // SQLite, so the guard is an explicit column-existence check
      // instead (see the block comment above MIGRATIONS for why this
      // guard is needed at all).
      const columns = db.pragma('table_info(servers)') as Array<{ name: string }>;
      const hasColumn = columns.some((c) => c.name === 'offline_alerted_at');
      if (!hasColumn) {
        db.exec('ALTER TABLE servers ADD COLUMN offline_alerted_at TEXT;');
      }
    },
  },
  {
    version: 4,
    description: 'Composite index to support latest-event-per-category lookups',
    up: (db) => {
      // Backs repository.ts's listLatestEventPerCategory(ForAllServers):
      // a correlated subquery filtering on (server_id, category) and
      // ordering by (created_at DESC, id DESC) LIMIT 1 for every row in
      // the outer scan. Without this index the existing
      // idx_events_server_created (server_id, created_at) index cannot
      // satisfy the `category` predicate, so SQLite falls back to
      // scanning every event row per server for each correlated lookup.
      // This composite index lets the subquery resolve as a single
      // index range seek instead.
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_events_server_category_created
        ON events (server_id, category, created_at DESC, id DESC);
      `);
    },
  },
  {
    version: 5,
    description: 'Enrollment claim hash + pending-key reveal TTL on servers (D1/D3/D5)',
    up: (db) => {
      // See the block comment above MIGRATIONS for why this is a
      // column-existence guard rather than a bare ALTER TABLE: a
      // pre-existing DB may already be at a schema shape close to this
      // one from before the migration runner existed. That is not the
      // case here (this step has no historical inline-SCHEMA
      // counterpart), but the guard costs nothing and keeps every step
      // in this file re-runnable the same way.
      const columns = db.pragma('table_info(servers)') as Array<{ name: string }>;
      const names = new Set(columns.map((c) => c.name));
      if (!names.has('enrollment_claim_hash')) {
        db.exec('ALTER TABLE servers ADD COLUMN enrollment_claim_hash TEXT;');
      }
      if (!names.has('pending_api_key_expires_at')) {
        db.exec('ALTER TABLE servers ADD COLUMN pending_api_key_expires_at TEXT;');
      }
    },
  },
  {
    version: 6,
    description: 'admin_actions audit trail for approve/revoke/reissue (D4)',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS admin_actions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          action TEXT NOT NULL CHECK (action IN ('approve', 'revoke', 'reissue')),
          server_id TEXT NOT NULL REFERENCES servers(id),
          admin_user_id TEXT NOT NULL REFERENCES users(id),
          reason TEXT,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_admin_actions_server_created ON admin_actions (server_id, created_at);
      `);
    },
  },
  {
    version: 7,
    description: 'Event envelope (eventId/occurredAt) + idempotent ingestion (E4/E5/E7)',
    up: (db) => {
      // event_id/occurred_at are nullable: older agents (pre-outbox) send
      // neither, and existing rows have neither — idempotency and
      // occurred-vs-received distinction are best-effort improvements
      // for agents that supply them, not a breaking requirement for
      // agents that don't (yet).
      const columns = db.pragma('table_info(events)') as Array<{ name: string }>;
      const names = new Set(columns.map((c) => c.name));
      if (!names.has('event_id')) {
        db.exec('ALTER TABLE events ADD COLUMN event_id TEXT;');
      }
      if (!names.has('occurred_at')) {
        db.exec('ALTER TABLE events ADD COLUMN occurred_at TEXT;');
      }
      // Partial unique index (event_id IS NOT NULL only) — enforces
      // idempotent ingestion (UNIQUE(server_id, event_id)) for agents
      // that supply an eventId, without constraining rows that don't.
      db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_events_server_eventid_unique
        ON events (server_id, event_id) WHERE event_id IS NOT NULL;
      `);
    },
  },
  {
    version: 8,
    description: 'Wave-2 C1: clear legacy plaintext pending_api_key rows with no TTL',
    up: (db) => {
      // Migration step 5 (version 5) added pending_api_key_expires_at as a
      // new nullable column for the TTL-bounded reveal model (D3). Any
      // server that was approved BEFORE that migration existed wrote a
      // plaintext pending_api_key under the OLD reveal-once model, which
      // never set an expiry — so after upgrading, that row has
      // pending_api_key IS NOT NULL and pending_api_key_expires_at IS
      // NULL. repository.ts's readPendingApiKey already treats a NULL
      // expiry as "not readable" defensively (never "valid forever"), so
      // this is not an exploitable read path today — but a plaintext
      // secret sitting indefinitely in the DB file with no TTL is still a
      // standing regression against the TTL model this hardening pass
      // requires. Clearing it here is the safer of the two options laid
      // out in the hardening brief: any server whose enrollment happened
      // to be mid-flight across this exact upgrade boundary needs an
      // admin-initiated reissue (D4) to get a retrievable key again — a
      // rare, one-time inconvenience, not a routine occurrence.
      db.exec(`
        UPDATE servers
        SET pending_api_key = NULL, pending_api_key_expires_at = NULL
        WHERE pending_api_key IS NOT NULL AND pending_api_key_expires_at IS NULL;
      `);
    },
  },
  {
    version: 9,
    description: 'Event stream + last successful backup per server',
    up: (db) => {
      db.exec(`
        ALTER TABLE events ADD COLUMN stream TEXT;
        ALTER TABLE servers ADD COLUMN last_backup_ok_at TEXT;
      `);
      const rows = db
        .prepare('SELECT id, server_id, category, severity, payload, created_at, occurred_at FROM events')
        .all() as Array<{
        id: number;
        server_id: string;
        category: EventCategory | 'heartbeat';
        severity: Severity;
        payload: string;
        created_at: string;
        occurred_at: string | null;
      }>;
      const setStream = db.prepare('UPDATE events SET stream = ? WHERE id = ?');
      const lastOk = new Map<string, string>();
      for (const row of rows) {
        let payload: EventPayload | null = null;
        try {
          payload = JSON.parse(row.payload) as EventPayload;
        } catch {
          // Нечитаний payload лишається у потоці своєї категорії.
        }
        const stream = classifyEvent(row.category, row.severity, payload);
        setStream.run(stream, row.id);
        if (isSuccessfulBackup(stream, row.severity, payload)) {
          const at = eventTime(row.occurred_at, row.created_at);
          if (at > (lastOk.get(row.server_id) ?? '')) {
            lastOk.set(row.server_id, at);
          }
        }
      }
      const setLastOk = db.prepare('UPDATE servers SET last_backup_ok_at = ? WHERE id = ?');
      for (const [serverId, at] of lastOk) {
        setLastOk.run(at, serverId);
      }
      // Індекс за виразом: «остання подія потоку» — один перехід по
      // індексу на сервер, а не сортування всієї історії на кожне
      // опитування dashboard.
      db.exec(`
        CREATE INDEX idx_events_server_stream_time
        ON events (server_id, stream, COALESCE(occurred_at, created_at) DESC, created_at DESC, id DESC);
      `);
    },
  },
  {
    version: 10,
    description: 'Ключ API не зберігається відкритим: вікно видачі замість pending_api_key',
    up: (db) => {
      // secure_delete: інакше стертий ключ лишився б у вільних сторінках
      // файла бази та в кожному його backup.
      db.pragma('secure_delete = ON');
      // Хто мав ще не забраний чинний ключ, забере новий у тому самому
      // вікні; решті потрібен reissue, як і до міграції.
      db.exec(`
        ALTER TABLE servers ADD COLUMN key_issue_until TEXT;
        UPDATE servers SET key_issue_until = pending_api_key_expires_at
          WHERE status = 'approved' AND pending_api_key IS NOT NULL;
        UPDATE servers SET pending_api_key = NULL, pending_api_key_expires_at = NULL;
        ALTER TABLE servers DROP COLUMN pending_api_key;
        ALTER TABLE servers DROP COLUMN pending_api_key_expires_at;
      `);
    },
  },
  {
    version: 11,
    description: 'Профіль сервера (always-on / working-hours) і час останнього ввімкнення',
    up: (db) => {
      db.exec(`
        ALTER TABLE servers ADD COLUMN server_profile TEXT;
        ALTER TABLE servers ADD COLUMN online_since TEXT;
      `);
    },
  },
  {
    version: 12,
    description: 'Події з категорією, якої ця версія не знає: зняти CHECK з events.category',
    up: (db) => {
      // SQLite не вміє прибрати CHECK, тож таблицю створено заново; рядки,
      // id та індекси ті самі.
      const indexes = db
        .prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'events' AND sql IS NOT NULL")
        .all() as Array<{ sql: string }>;
      db.exec(`
        CREATE TABLE events_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          server_id TEXT NOT NULL REFERENCES servers(id),
          category TEXT NOT NULL,
          severity TEXT NOT NULL CHECK (severity IN ('SUCCESS', 'WARNING', 'ERROR', 'CRITICAL')),
          payload TEXT NOT NULL,
          created_at TEXT NOT NULL,
          event_id TEXT,
          occurred_at TEXT,
          stream TEXT
        );
        INSERT INTO events_new (id, server_id, category, severity, payload, created_at, event_id, occurred_at, stream)
          SELECT id, server_id, category, severity, payload, created_at, event_id, occurred_at, stream FROM events;
        DROP TABLE events;
        ALTER TABLE events_new RENAME TO events;
      `);
      for (const { sql } of indexes) {
        db.exec(sql);
      }
    },
  },
  {
    version: 13,
    description: 'Вимкнення локального облікового запису (users.disabled_at)',
    up: (db) => {
      db.exec('ALTER TABLE users ADD COLUMN disabled_at TEXT;');
    },
  },
  {
    version: 14,
    description: 'Час, на який чинні версія та профіль сервера (servers.agent_info_at)',
    up: (db) => {
      db.exec('ALTER TABLE servers ADD COLUMN agent_info_at TEXT;');
    },
  },
  {
    version: 15,
    description: 'Час версії та час профілю — окремо: агент може передати лише одне з них',
    up: (db) => {
      db.exec(`
        ALTER TABLE servers ADD COLUMN bravo_version_at TEXT;
        ALTER TABLE servers ADD COLUMN server_profile_at TEXT;
        UPDATE servers SET bravo_version_at = agent_info_at WHERE bravo_version IS NOT NULL;
        UPDATE servers SET server_profile_at = agent_info_at WHERE server_profile IS NOT NULL;
        ALTER TABLE servers DROP COLUMN agent_info_at;
      `);
    },
  },
  {
    version: 16,
    description: 'Кілька месенджерів: вибір каналів і окрема мітка доставки для кожного',
    up: (db) => {
      // Досі єдиним каналом був Discord, тож наявні мітки — його.
      db.exec(`
        CREATE TABLE alert_channels (
          channel TEXT PRIMARY KEY,
          enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
          updated_at TEXT NOT NULL,
          updated_by TEXT NOT NULL REFERENCES users(id)
        );
        CREATE TABLE offline_alerts (
          server_id TEXT NOT NULL REFERENCES servers(id),
          channel TEXT NOT NULL,
          alerted_at TEXT NOT NULL,
          PRIMARY KEY (server_id, channel)
        );
        INSERT INTO offline_alerts (server_id, channel, alerted_at)
          SELECT id, 'discord', offline_alerted_at FROM servers WHERE offline_alerted_at IS NOT NULL;
        ALTER TABLE servers DROP COLUMN offline_alerted_at;
      `);
    },
  },
  {
    version: 17,
    description: 'Повідомлення закладів із чергою доставки та одноразові коди підключення',
    up: (db) => {
      db.exec(`
        ALTER TABLE servers ADD COLUMN institution_name TEXT;
        ALTER TABLE servers ADD COLUMN registered_by_code INTEGER NOT NULL DEFAULT 0;

        CREATE TABLE notifications (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          server_id TEXT NOT NULL REFERENCES servers(id),
          notification_id TEXT NOT NULL,
          route TEXT NOT NULL CHECK (route IN ('general', 'alerts')),
          severity TEXT NOT NULL CHECK (severity IN ('SUCCESS', 'WARNING', 'ERROR', 'CRITICAL')),
          title TEXT NOT NULL,
          text TEXT NOT NULL,
          test INTEGER NOT NULL CHECK (test IN (0, 1)),
          bravo_version TEXT,
          occurred_at TEXT NOT NULL,
          created_at TEXT NOT NULL,
          UNIQUE (server_id, notification_id)
        );
        CREATE INDEX idx_notifications_created ON notifications (created_at);

        CREATE TABLE notification_deliveries (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          notification_id INTEGER NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
          server_id TEXT NOT NULL REFERENCES servers(id),
          channel TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('pending', 'delivered', 'failed', 'skipped')),
          reason TEXT,
          http_status INTEGER,
          attempts INTEGER NOT NULL DEFAULT 0,
          last_attempt_at TEXT,
          next_attempt_at TEXT,
          completed_at TEXT,
          UNIQUE (notification_id, channel)
        );
        CREATE INDEX idx_deliveries_pending ON notification_deliveries (channel, server_id, id) WHERE status = 'pending';
        CREATE INDEX idx_deliveries_completed ON notification_deliveries (channel, server_id, completed_at);

        -- Коли в канал можна писати знову: темп, Retry-After, пауза після
        -- збою та оренда на час відправки, якщо процесів кілька.
        CREATE TABLE channel_slots (
          channel TEXT PRIMARY KEY,
          set_at TEXT NOT NULL,
          next_at TEXT NOT NULL
        );

        CREATE TABLE enrollment_codes (
          id TEXT PRIMARY KEY,
          code_hash TEXT NOT NULL UNIQUE,
          institution_name TEXT NOT NULL,
          institution_code TEXT NOT NULL,
          product_type TEXT NOT NULL CHECK (product_type IN ('LIMS', 'VETOFFICE')),
          -- Не NULL — код видано для заміни ключа саме цього сервера.
          server_id TEXT REFERENCES servers(id),
          created_at TEXT NOT NULL,
          created_by TEXT NOT NULL REFERENCES users(id),
          expires_at TEXT NOT NULL,
          revoked_at TEXT,
          used_at TEXT,
          used_server_id TEXT REFERENCES servers(id),
          used_claim_hash TEXT
        );
      `);
    },
  },
  {
    version: 18,
    description: 'Монітор 1.1: добова історія, контакти, теги, взяття в роботу, записи справ',
    up: (db) => {
      // server_id = NULL — дія над закладом або тегом. Без CHECK на action:
      // нова дія не потребує міграції.
      db.exec(`
        CREATE TABLE admin_actions_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          action TEXT NOT NULL,
          server_id TEXT REFERENCES servers(id),
          institution_code TEXT,
          admin_user_id TEXT NOT NULL REFERENCES users(id),
          reason TEXT,
          created_at TEXT NOT NULL
        );
        INSERT INTO admin_actions_new (id, action, server_id, admin_user_id, reason, created_at)
          SELECT id, action, server_id, admin_user_id, reason, created_at FROM admin_actions;
        DROP TABLE admin_actions;
        ALTER TABLE admin_actions_new RENAME TO admin_actions;
        CREATE INDEX idx_admin_actions_server_created ON admin_actions (server_id, created_at);
        CREATE INDEX idx_admin_actions_institution_created ON admin_actions (institution_code, created_at)
          WHERE institution_code IS NOT NULL;

        -- Найкращий результат ночі. sftp і smb: NULL — невідомо, off — вимкнено.
        CREATE TABLE backup_nights (
          server_id TEXT NOT NULL REFERENCES servers(id),
          night TEXT NOT NULL,
          outcome TEXT NOT NULL CHECK (outcome IN ('ok', 'warning', 'local_only', 'partial', 'failed', 'skipped')),
          local_ok_at TEXT,
          sftp TEXT CHECK (sftp IN ('ok', 'warning', 'failed', 'off')),
          smb TEXT CHECK (smb IN ('ok', 'warning', 'failed', 'off')),
          started_at TEXT,
          finished_at TEXT NOT NULL,
          duration_ms INTEGER,
          generation_id TEXT,
          published_count INTEGER,
          enabled_count INTEGER,
          reason TEXT,
          attempts INTEGER NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (server_id, night)
        ) WITHOUT ROWID;
        CREATE INDEX idx_backup_nights_night ON backup_nights (night, server_id, outcome, sftp, smb);

        -- Останній за ніч результат обслуговування й перевірки стану.
        CREATE TABLE stream_nights (
          server_id TEXT NOT NULL REFERENCES servers(id),
          night TEXT NOT NULL,
          stream TEXT NOT NULL CHECK (stream IN ('maintenance', 'health')),
          outcome TEXT NOT NULL CHECK (outcome IN ('ok', 'warning', 'error')),
          at TEXT NOT NULL,
          duration_ms INTEGER,
          PRIMARY KEY (server_id, night, stream)
        ) WITHOUT ROWID;
        CREATE INDEX idx_stream_nights_night ON stream_nights (night, server_id, stream, outcome);

        -- Ночі, підсумок яких не вдався: їх буде перераховано з подій.
        CREATE TABLE night_recounts (
          server_id TEXT NOT NULL REFERENCES servers(id),
          night TEXT NOT NULL,
          attempts INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (server_id, night)
        ) WITHOUT ROWID;

        CREATE TABLE institution_contacts (
          institution_code TEXT PRIMARY KEY,
          contact_name TEXT NOT NULL,
          role TEXT,
          phone TEXT NOT NULL,
          hours TEXT,
          note TEXT,
          updated_at TEXT NOT NULL,
          updated_by TEXT NOT NULL REFERENCES users(id)
        );

        CREATE TABLE acknowledgements (
          server_id TEXT PRIMARY KEY REFERENCES servers(id),
          kind TEXT NOT NULL CHECK (kind IN ('work', 'planned')),
          problem_keys TEXT NOT NULL,
          -- Ті з них, що відтоді не зникали; порожньо — справу закрито.
          open_keys TEXT NOT NULL,
          closed_at TEXT,
          note TEXT,
          until TEXT NOT NULL,
          created_at TEXT NOT NULL,
          created_by TEXT NOT NULL REFERENCES users(id)
        );

        CREATE TABLE case_notes (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          server_id TEXT NOT NULL REFERENCES servers(id),
          text TEXT NOT NULL,
          created_at TEXT NOT NULL,
          created_by TEXT NOT NULL REFERENCES users(id)
        );
        CREATE INDEX idx_case_notes_server_created ON case_notes (server_id, created_at);

        -- name_key — назва малими літерами: NOCASE у SQLite не знає кирилиці.
        CREATE TABLE tags (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          name_key TEXT NOT NULL UNIQUE,
          color INTEGER NOT NULL,
          created_at TEXT NOT NULL,
          created_by TEXT NOT NULL REFERENCES users(id)
        );
        CREATE TABLE institution_tags (
          institution_code TEXT NOT NULL,
          tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
          PRIMARY KEY (institution_code, tag_id)
        ) WITHOUT ROWID;
        CREATE INDEX idx_institution_tags_tag ON institution_tags (tag_id);

        -- Від якої ночі рахувати звичну кількість частин копії.
        ALTER TABLE servers ADD COLUMN parts_baseline_from TEXT;

        CREATE INDEX idx_events_time
          ON events (COALESCE(occurred_at, created_at) DESC, id DESC, server_id, stream, severity);
        CREATE INDEX idx_events_server_time
          ON events (server_id, COALESCE(occurred_at, created_at) DESC, id DESC, stream, severity);
      `);

      // Тут проходять усі збережені події, тож строк їх зберігання неважливий.
      const writer = new NightWriter(db, 400);
      const now = new Date().toISOString();
      // Сторінками: усі тіла подій разом — сотні мегабайтів.
      const page = db.prepare(
        `SELECT id, server_id, stream, severity, payload, created_at, occurred_at FROM events
         WHERE id > ? AND stream IN ('backup', 'backup_notice', 'maintenance', 'health') ORDER BY id LIMIT 500`,
      );
      for (let lastId = 0, rows: StoredEvent[]; (rows = page.all(lastId) as StoredEvent[]).length > 0; ) {
        for (const row of rows) {
          lastId = row.id;
          const event = toNightEvent(row);
          if (event) {
            writer.record(event, now);
          }
        }
      }
    },
  },
  {
    version: 19,
    description: 'Перерахунок ночей: спокійна перевірка стану — успіх, причини простими словами',
    up: (db) => {
      // Лише черга: самі ночі частинами перерахує NightWriter.recount. Ніч
      // рахується заново вся, тож кожен її збережений підсумок мусить мати
      // подію, з якої його зроблено: інакше його не було б з чого відновити.
      db.exec(`
        INSERT OR IGNORE INTO night_recounts (server_id, night)
        SELECT changed.server_id, changed.night FROM (
          SELECT server_id, night FROM stream_nights WHERE stream = 'health' AND outcome = 'warning'
          UNION SELECT server_id, night FROM backup_nights WHERE reason IS NOT NULL
        ) AS changed
        WHERE NOT EXISTS (
          SELECT 1 FROM stream_nights AS n WHERE n.server_id = changed.server_id AND n.night = changed.night AND NOT EXISTS (
            SELECT 1 FROM events AS e WHERE e.server_id = n.server_id AND e.stream = n.stream AND COALESCE(e.occurred_at, e.created_at) = n.at)
        ) AND NOT EXISTS (
          SELECT 1 FROM backup_nights AS n WHERE n.server_id = changed.server_id AND n.night = changed.night AND NOT EXISTS (
            SELECT 1 FROM events AS e WHERE e.server_id = n.server_id AND e.stream IN ('backup', 'backup_notice')
              AND COALESCE(e.occurred_at, e.created_at) = n.finished_at)
        );

        -- Записи в журналі останніх перевірок (listHealthLogWarnings) — з самого
        -- індексу: огляд читає їх для кожного сервера.
        CREATE INDEX idx_events_health_log ON events (
          server_id, COALESCE(occurred_at, created_at) DESC, created_at DESC, id DESC,
          CASE WHEN json_valid(payload) THEN json_extract(payload, '$.details.logWarningCount') END
        ) WHERE stream = 'health';
      `);
    },
  },
  {
    version: 20,
    description: 'Групи сповіщень колег',
    up: (db) => {
      // destination — те саме, що channel у offline_alerts, channel_slots і
      // notification_deliveries. address — chat_id або назва вебхука з .env,
      // ніколи не сама його адреса.
      db.exec(`
        CREATE TABLE alert_groups (
          id TEXT PRIMARY KEY,
          destination TEXT NOT NULL UNIQUE,
          name TEXT NOT NULL,
          name_key TEXT NOT NULL UNIQUE,
          enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
          messenger TEXT NOT NULL,
          address TEXT NOT NULL,
          level TEXT NOT NULL,
          connection INTEGER NOT NULL CHECK (connection IN (0, 1)),
          all_servers INTEGER NOT NULL CHECK (all_servers IN (0, 1)),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          updated_by TEXT NOT NULL REFERENCES users(id),
          UNIQUE (messenger, address)
        );
        CREATE TABLE alert_group_tags (
          group_id TEXT NOT NULL REFERENCES alert_groups(id) ON DELETE CASCADE,
          tag_id TEXT NOT NULL REFERENCES tags(id),
          PRIMARY KEY (group_id, tag_id)
        ) WITHOUT ROWID;
        CREATE INDEX idx_alert_group_tags_tag ON alert_group_tags (tag_id);
      `);
    },
  },
  {
    version: 21,
    description: 'Власні налаштування вигляду кожного користувача',
    up: (db) => {
      db.exec("ALTER TABLE users ADD COLUMN settings TEXT NOT NULL DEFAULT '{}'");
    },
  },
  {
    version: 22,
    description: 'Паспорти серверів',
    up: (db) => {
      // data — перевірений JSON (passport.ts), лише останній.
      db.exec(`
        CREATE TABLE server_passports (
          server_id TEXT PRIMARY KEY REFERENCES servers(id) ON DELETE CASCADE,
          received_at TEXT NOT NULL,
          data TEXT NOT NULL
        );
      `);
    },
  },
];

// Runs every migration whose version is greater than the DB's current
// `user_version`, strictly in ascending order, each wrapped in its own
// transaction. `db.transaction()` (better-sqlite3) issues BEGIN/COMMIT
// and auto-ROLLBACKs on a thrown error, so a failing step leaves the
// schema exactly as it was before that step started — never partially
// applied — and `user_version` is only advanced as part of the same
// transaction as the step's DDL, so it is never bumped for a step that
// didn't fully succeed.
//
// Caveat (verified, not assumed): SQLite supports transactional DDL for
// CREATE TABLE / CREATE INDEX / ALTER TABLE ADD COLUMN — the statements
// used by every step above — and PRAGMA user_version writes to the DB
// header, which also participates in the enclosing transaction and rolls
// back with it. This does NOT generalize to every PRAGMA: e.g.
// `journal_mode` cannot be changed inside a transaction and must run
// (and does run, in db.ts, before migrations start) outside one. It also
// does not generalize to `VACUUM` or to some ALTER TABLE forms in older
// SQLite versions (e.g. table-rebuilding RENAME/DROP COLUMN semantics
// pre-3.35) — none of which are used by the steps above.
//
// A thrown error here is intentionally left uncaught: `openDb()` calls
// this synchronously at module load (see src/index.ts), so an error
// propagates straight out and aborts process startup. Nothing in this
// codebase should ever wrap this call in a try/catch that logs and
// continues — a partially-migrated schema must never be treated as
// usable.
export function runMigrations(db: Db, migrations: Migration[] = MIGRATIONS): void {
  const currentVersion = db.pragma('user_version', { simple: true }) as number;
  const ordered = [...migrations].sort((a, b) => a.version - b.version);

  // Wave-2 C2: fail closed if this DB has already been migrated further
  // than this binary knows how to run. This happens when an OLDER binary
  // (e.g. a rollback deploy) is pointed at a DB file a NEWER binary
  // already migrated — running is not safe: the older binary's queries
  // may reference columns/tables/constraints that don't match what's
  // actually on disk, or simply be unaware of invariants the newer schema
  // relies on, and could silently corrupt data. This check must happen
  // BEFORE the loop below: the loop naturally applies zero steps in this
  // situation (every migration.version <= currentVersion), which looks
  // "fine" from the loop's perspective but gives no signal to whoever is
  // running a stale binary against a newer schema that anything is wrong.
  const latestKnownVersion = ordered.length > 0 ? ordered[ordered.length - 1].version : 0;
  if (currentVersion > latestKnownVersion) {
    throw new Error(
      `Database schema version ${currentVersion} is newer than supported version ${latestKnownVersion}. Refusing to start.`,
    );
  }

  for (const migration of ordered) {
    if (migration.version <= currentVersion) {
      continue;
    }
    const applyStep = db.transaction(() => {
      migration.up(db);
      // PRAGMA can't take a bound parameter; version is our own
      // integer literal, never user input.
      db.pragma(`user_version = ${migration.version}`);
    });
    try {
      applyStep();
    } catch (err) {
      const cause = err instanceof Error ? err : new Error(String(err));
      throw new Error(
        `Migration ${migration.version} ("${migration.description}") failed — startup aborted, DB left at user_version=${currentVersion < migration.version ? db.pragma('user_version', { simple: true }) : currentVersion}: ${cause.message}`,
        { cause },
      );
    }
  }
}
