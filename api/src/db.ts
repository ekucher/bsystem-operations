import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { runMigrations } from './migrations.js';

export type Db = Database.Database;

export function openDb(dbPath: string): Db {
  if (dbPath !== ':memory:') {
    mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new Database(dbPath);
  // journal_mode is a connection-level pragma that SQLite refuses to
  // change inside a transaction, so it's set here, before any migration
  // runs — never inside migrations.ts's per-step transactions.
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  // Bring the schema from whatever it was (including "brand new, empty
  // file") up to the latest version. Throws (and aborts startup, see
  // src/index.ts) if any step fails — never silently continues.
  runMigrations(db);
  return db;
}

// Кидає помилку, якщо база не приймає запис (повний диск, лише читання).
// Рядок додається й видаляється в одній транзакції: SQLite справді пише її
// у WAL, але в таблиці нічого не лишається. Відкладена перевірка зовнішніх
// ключів діє лише до кінця транзакції — рядок не належить жодному серверу.
export function assertWritable(db: Db): void {
  db.transaction(() => {
    db.pragma('defer_foreign_keys = ON');
    db.exec(`
      INSERT INTO offline_alerts (server_id, channel, alerted_at) VALUES ('write-check', 'write-check', '');
      DELETE FROM offline_alerts WHERE server_id = 'write-check';
    `);
  })();
}
