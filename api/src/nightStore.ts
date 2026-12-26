import type { Db } from './db.js';
import type { EventStream } from './eventStream.js';
import type { CopyState, RunOutcome } from './monitorViews.js';
import { isCompleteCopy, summarizeBackup, summarizeStreamNight, type BackupRun } from './nightSummary.js';

export interface BackupNightRow {
  server_id: string;
  night: string;
  outcome: BackupRun['outcome'];
  local_ok_at: string | null;
  // NULL — невідомо.
  sftp: Exclude<CopyState, 'unknown'> | null;
  smb: Exclude<CopyState, 'unknown'> | null;
  started_at: string | null;
  finished_at: string;
  duration_ms: number | null;
  generation_id: string | null;
  published_count: number | null;
  enabled_count: number | null;
  reason: string | null;
  attempts: number;
}

const RANK: Record<BackupRun['outcome'], number> = { skipped: 0, failed: 1, partial: 2, local_only: 3, warning: 4, ok: 5 };
const known = (state: CopyState) => (state === 'unknown' ? null : state);

// Добовий підсумок події. Викликається в транзакції, що записує саму подію, і
// міграцією 18 для вже збережених. Порядок надходження на результат не
// впливає: черга агента віддає старі події після нових.
export class NightWriter {
  private readonly selectBackup;
  private readonly upsertBackup;
  private readonly upsertStream;

  constructor(db: Db) {
    this.selectBackup = db.prepare('SELECT * FROM backup_nights WHERE server_id = ? AND night = ?');
    this.upsertBackup = db.prepare(
      `INSERT OR REPLACE INTO backup_nights
         (server_id, night, outcome, local_ok_at, sftp, smb, started_at, finished_at, duration_ms, generation_id,
          published_count, enabled_count, reason, attempts, updated_at)
       VALUES (@server_id, @night, @outcome, @local_ok_at, @sftp, @smb, @started_at, @finished_at, @duration_ms, @generation_id,
          @published_count, @enabled_count, @reason, @attempts, @updated_at)`,
    );
    this.upsertStream = db.prepare(
      `INSERT INTO stream_nights (server_id, night, stream, outcome, at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (server_id, night, stream) DO UPDATE SET outcome = excluded.outcome, at = excluded.at
       WHERE excluded.at >= stream_nights.at`,
    );
  }

  record(event: { serverId: string; stream: EventStream; severity: string; payload: unknown; at: string }, now: string): void {
    if (event.stream === 'maintenance' || event.stream === 'health') {
      const { night, outcome } = summarizeStreamNight(event);
      this.upsertStream.run(event.serverId, night, event.stream, outcome, event.at);
      return;
    }
    const run = summarizeBackup(event);
    if (run) {
      this.recordBackup(event.serverId, run, now);
    }
  }

  private recordBackup(serverId: string, run: BackupRun, now: string): void {
    const previous = this.selectBackup.get(serverId, run.night) as BackupNightRow | undefined;
    const attempts = (previous?.attempts ?? 0) + (run.outcome === 'skipped' ? 0 : 1);
    const better =
      previous === undefined ||
      RANK[run.outcome] > RANK[previous.outcome] ||
      (run.outcome === previous.outcome && run.finishedAt >= previous.finished_at);
    const row: Omit<BackupNightRow, 'local_ok_at' | 'attempts'> = better
      ? {
          server_id: serverId,
          night: run.night,
          outcome: run.outcome,
          sftp: known(run.sftp),
          smb: known(run.smb),
          started_at: run.startedAt,
          finished_at: run.finishedAt,
          duration_ms: run.durationMs,
          generation_id: run.generationId,
          published_count: run.published,
          enabled_count: run.enabled,
          reason: run.reason,
        }
      : previous;
    const okAt = [previous?.local_ok_at, isCompleteCopy(run.outcome) ? run.finishedAt : null].filter((at) => at != null);
    this.upsertBackup.run({ ...row, local_ok_at: okAt.sort().pop() ?? null, attempts, updated_at: now });
  }
}

export interface CopyTotals {
  server_id: string;
  local_ok_at: string | null;
  // Те саме на заданий час у минулому.
  local_ok_before: string | null;
  sftp_at: string | null;
  smb_at: string | null;
  first_night: string;
  max_enabled: number | null;
}

export class NightStore {
  constructor(private readonly db: Db) {}

  // Один прохід таблицею замість пошуку для кожного сервера.
  totals(before: string): Map<string, CopyTotals> {
    const rows = this.db
      .prepare(
        `SELECT n.server_id, MAX(local_ok_at) AS local_ok_at,
           MAX(CASE WHEN finished_at <= ? THEN local_ok_at END) AS local_ok_before,
           MAX(CASE WHEN sftp IN ('ok', 'warning') THEN finished_at END) AS sftp_at,
           MAX(CASE WHEN smb IN ('ok', 'warning') THEN finished_at END) AS smb_at,
           MIN(night) AS first_night,
           MAX(CASE WHEN local_ok_at IS NOT NULL AND night >= COALESCE(s.parts_baseline_from, '') THEN enabled_count END) AS max_enabled
         FROM backup_nights n JOIN servers s ON s.id = n.server_id
         GROUP BY n.server_id`,
      )
      .all(before) as CopyTotals[];
    return new Map(rows.map((row) => [row.server_id, row]));
  }

  // Найновіші першими.
  recent(from: string): Map<string, BackupNightRow[]> {
    const rows = this.db
      .prepare('SELECT * FROM backup_nights WHERE night >= ? ORDER BY server_id, night DESC')
      .all(from) as BackupNightRow[];
    const grouped = new Map<string, BackupNightRow[]>();
    for (const row of rows) {
      const list = grouped.get(row.server_id);
      if (list) {
        list.push(row);
      } else {
        grouped.set(row.server_id, [row]);
      }
    }
    return grouped;
  }

  backupNights(serverId: string, from: string, to: string): BackupNightRow[] {
    return this.db
      .prepare('SELECT * FROM backup_nights WHERE server_id = ? AND night BETWEEN ? AND ? ORDER BY night')
      .all(serverId, from, to) as BackupNightRow[];
  }

  firstNight(serverId: string): string | null {
    const row = this.db.prepare('SELECT MIN(night) AS night FROM backup_nights WHERE server_id = ?').get(serverId) as {
      night: string | null;
    };
    return row.night;
  }

  streamNights(serverId: string, from: string, to: string): { night: string; stream: string; outcome: RunOutcome }[] {
    return this.db
      .prepare('SELECT night, stream, outcome FROM stream_nights WHERE server_id = ? AND night BETWEEN ? AND ?')
      .all(serverId, from, to) as { night: string; stream: string; outcome: RunOutcome }[];
  }

  // Масивами, а не об'єктами: за 400 ночей рядків десятки тисяч.
  fleetBackupNights(from: string, to: string): IterableIterator<[string, string, BackupRun['outcome'], string | null, string | null]> {
    return this.db
      .prepare('SELECT server_id, night, outcome, sftp, smb FROM backup_nights WHERE night BETWEEN ? AND ?')
      .raw()
      .iterate(from, to) as IterableIterator<[string, string, BackupRun['outcome'], string | null, string | null]>;
  }

  // Найгірший результат сервера за період і скільки ночей його мають, рахуючи
  // від першої очікуваної (expectedFrom) до settledTo.
  fleetStreamResults(
    from: string,
    to: string,
    expectedFrom: Record<string, string>,
    settledTo: string,
  ): { server_id: string; stream: 'maintenance' | 'health'; worst: number; settled: number }[] {
    return this.db
      .prepare(
        `SELECT n.server_id, n.stream, MAX(CASE n.outcome WHEN 'error' THEN 3 WHEN 'warning' THEN 2 ELSE 1 END) AS worst,
           SUM(n.night >= expected.value AND n.night <= ?) AS settled
         FROM json_each(?) AS expected CROSS JOIN stream_nights n
         WHERE n.server_id = expected.key AND n.night BETWEEN ? AND ? GROUP BY n.server_id, n.stream`,
      )
      .all(settledTo, JSON.stringify(expectedFrom), from, to) as {
      server_id: string;
      stream: 'maintenance' | 'health';
      worst: number;
      settled: number;
    }[];
  }

  deleteOlderThan(night: string): number {
    return this.db.transaction(
      () =>
        this.db.prepare('DELETE FROM backup_nights WHERE night < ?').run(night).changes +
        this.db.prepare('DELETE FROM stream_nights WHERE night < ?').run(night).changes,
    )();
  }
}
