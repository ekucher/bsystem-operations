import type { Db } from './db.js';
import { cloudTerms } from './eventText.js';
import { eventTime, type EventStream } from './eventStream.js';
import { DAY_MS, nightOf, nightStartMs, oldestDetailedNight } from './kyivTime.js';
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

export interface NightEvent {
  id: number;
  serverId: string;
  stream: EventStream;
  severity: string;
  payload: unknown;
  at: string;
}

export interface StoredEvent {
  id: number;
  server_id: string;
  stream: EventStream;
  severity: string;
  payload: string;
  created_at: string;
  occurred_at: string | null;
}

// null — час рядка не розібрати.
export function toNightEvent(row: StoredEvent): NightEvent | null {
  if (Number.isNaN(Date.parse(row.created_at))) {
    return null;
  }
  let payload: unknown = null;
  try {
    payload = JSON.parse(row.payload);
  } catch {
    // Без тіла результат копіювання невідомий; обслуговування й перевірку
    // стану видно із severity.
  }
  const at = eventTime(row.occurred_at, row.created_at);
  return { id: row.id, serverId: row.server_id, stream: row.stream, severity: row.severity, payload, at };
}

function nightOfEvent(event: NightEvent): string {
  try {
    const night = event.stream === 'backup' || event.stream === 'backup_notice' ? summarizeBackup(event)?.night : summarizeStreamNight(event)?.night;
    return night ?? nightOf(Date.parse(event.at));
  } catch {
    return nightOf(Date.parse(event.at));
  }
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

  constructor(
    private readonly db: Db,
    private readonly eventRetentionDays = 90,
  ) {
    this.selectBackup = db.prepare('SELECT * FROM backup_nights WHERE server_id = ? AND night = ?');
    this.upsertBackup = db.prepare(
      `INSERT OR REPLACE INTO backup_nights
         (server_id, night, outcome, local_ok_at, sftp, smb, started_at, finished_at, duration_ms, generation_id,
          published_count, enabled_count, reason, attempts, updated_at)
       VALUES (@server_id, @night, @outcome, @local_ok_at, @sftp, @smb, @started_at, @finished_at, @duration_ms, @generation_id,
          @published_count, @enabled_count, @reason, @attempts, @updated_at)`,
    );
    this.upsertStream = db.prepare(
      `INSERT INTO stream_nights (server_id, night, stream, outcome, at, duration_ms) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (server_id, night, stream)
       DO UPDATE SET outcome = excluded.outcome, at = excluded.at, duration_ms = excluded.duration_ms
       WHERE excluded.at >= stream_nights.at`,
    );
  }

  // Збій підсумку не має губити саму подію. Ніч при цьому стає невідомою
  // (рядок видалено), а не лишається зі старим «ok», і чекає на перерахунок.
  // Якщо база не приймає і цього, помилка йде далі: подія лишиться в агента.
  record(event: NightEvent, now: string): void {
    try {
      this.db.transaction(() => this.apply(event, now, null))();
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(`nights: summary failed, server=${event.serverId} event=${event.id}: ${err instanceof Error ? err.message : 'unknown error'}`);
      const night = nightOfEvent(event);
      if (night < oldestDetailedNight(new Date(now), this.eventRetentionDays)) {
        // Подій тієї ночі вже немає: з чого її перерахувати, невідомо, а
        // збережений підсумок відновити було б нічим.
        return;
      }
      for (const table of ['backup_nights', 'stream_nights']) {
        this.db.prepare(`DELETE FROM ${table} WHERE server_id = ? AND night = ?`).run(event.serverId, night);
      }
      this.db.prepare('INSERT OR IGNORE INTO night_recounts (server_id, night) VALUES (?, ?)').run(event.serverId, night);
    }
  }

  // Ночі, підсумок яких не вдався або рахується вже інакше (міграція 19), —
  // заново з подій, щонайбільше limit за раз:
  // API тим часом стоїть. Ті, що не вдалися й тут, — лише з retryFailed і
  // після решти, щоб не займали чергу.
  recount(now: string, { limit = 50, retryFailed = true } = {}): number {
    this.db.prepare('DELETE FROM night_recounts WHERE night < ?').run(oldestDetailedNight(new Date(now), this.eventRetentionDays));
    const pending = this.db
      .prepare(`SELECT server_id, night FROM night_recounts ${retryFailed ? '' : 'WHERE attempts = 0'} ORDER BY attempts, night DESC LIMIT ?`)
      .all(limit) as { server_id: string; night: string }[];
    let done = 0;
    for (const { server_id: serverId, night } of pending) {
      try {
        this.db.transaction(() => {
          this.db.prepare('DELETE FROM backup_nights WHERE server_id = ? AND night = ?').run(serverId, night);
          this.db.prepare('DELETE FROM stream_nights WHERE server_id = ? AND night = ?').run(serverId, night);
          // Подію надсилають наприкінці прогону, найдовше — за три доби.
          const from = nightStartMs(night);
          const rows = this.db
            .prepare(
              `SELECT id, server_id, stream, severity, payload, created_at, occurred_at FROM events
               WHERE server_id = ? AND COALESCE(occurred_at, created_at) >= ? AND COALESCE(occurred_at, created_at) < ? ORDER BY id`,
            )
            .all(serverId, new Date(from - DAY_MS).toISOString(), new Date(from + 5 * DAY_MS).toISOString()) as StoredEvent[];
          for (const row of rows) {
            const event = toNightEvent(row);
            if (event) {
              this.apply(event, now, night);
            }
          }
          this.db.prepare('DELETE FROM night_recounts WHERE server_id = ? AND night = ?').run(serverId, night);
        })();
        done += 1;
      } catch (err) {
        // eslint-disable-next-line no-console
        console.error(`nights: recount failed, server=${serverId} night=${night}: ${err instanceof Error ? err.message : 'unknown error'}`);
        this.db.prepare('UPDATE night_recounts SET attempts = attempts + 1 WHERE server_id = ? AND night = ?').run(serverId, night);
      }
    }
    return done;
  }

  // only — лише події цієї ночі.
  private apply(event: NightEvent, now: string, only: string | null): void {
    if (event.stream === 'maintenance' || event.stream === 'health') {
      const result = summarizeStreamNight(event);
      if (result && (only === null || result.night === only)) {
        this.upsertStream.run(event.serverId, result.night, event.stream, result.outcome, event.at, result.durationMs);
      }
      return;
    }
    const run = summarizeBackup(event);
    if (run && (only === null || run.night === only)) {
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

// Причини, збережені до «Хмари», читаються вже новими словами.
const readable = (row: BackupNightRow): BackupNightRow => (row.reason === null ? row : { ...row, reason: cloudTerms(row.reason) });

export class NightStore {
  constructor(private readonly db: Db) {}

  // Один прохід таблицею замість пошуку для кожного сервера.
  // Дата SFTP і мережевої папки лише з повних копій (isCompleteCopy): передана частина не є свіжою копією.
  totals(before: string, serverId: string | null = null): Map<string, CopyTotals> {
    const rows = this.db
      .prepare(
        `SELECT n.server_id, MAX(local_ok_at) AS local_ok_at,
           MAX(CASE WHEN finished_at <= ? THEN local_ok_at END) AS local_ok_before,
           MAX(CASE WHEN sftp IN ('ok', 'warning') AND outcome IN ('ok', 'warning', 'local_only') THEN finished_at END) AS sftp_at,
           MAX(CASE WHEN smb IN ('ok', 'warning') AND outcome IN ('ok', 'warning', 'local_only') THEN finished_at END) AS smb_at,
           MIN(night) AS first_night,
           MAX(CASE WHEN local_ok_at IS NOT NULL AND night >= COALESCE(s.parts_baseline_from, '') THEN enabled_count END) AS max_enabled
         FROM backup_nights n JOIN servers s ON s.id = n.server_id
         ${serverId === null ? '' : 'WHERE n.server_id = ?'}
         GROUP BY n.server_id`,
      )
      .all(...[before, serverId].filter((value) => value !== null)) as CopyTotals[];
    return new Map(rows.map((row) => [row.server_id, row]));
  }

  // Найновіші першими.
  recent(from: string, serverId: string | null = null): Map<string, BackupNightRow[]> {
    const rows = this.db
      .prepare(
        `SELECT * FROM backup_nights WHERE night >= ? ${serverId === null ? '' : 'AND server_id = ?'} ORDER BY server_id, night DESC`,
      )
      .all(...[from, serverId].filter((value) => value !== null)) as BackupNightRow[];
    const grouped = new Map<string, BackupNightRow[]>();
    for (const row of rows.map(readable)) {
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
    const rows = this.db
      .prepare('SELECT * FROM backup_nights WHERE server_id = ? AND night BETWEEN ? AND ? ORDER BY night')
      .all(serverId, from, to) as BackupNightRow[];
    return rows.map(readable);
  }

  firstNight(serverId: string): string | null {
    const row = this.db.prepare('SELECT MIN(night) AS night FROM backup_nights WHERE server_id = ?').get(serverId) as {
      night: string | null;
    };
    return row.night;
  }

  streamNights(
    serverId: string,
    from: string,
    to: string,
  ): { night: string; stream: string; outcome: RunOutcome; duration_ms: number | null }[] {
    return this.db
      .prepare('SELECT night, stream, outcome, duration_ms FROM stream_nights WHERE server_id = ? AND night BETWEEN ? AND ?')
      .all(serverId, from, to) as { night: string; stream: string; outcome: RunOutcome; duration_ms: number | null }[];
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

  fleetStreamNights(serverIds: string[], from: string, to: string): IterableIterator<[string, 'maintenance' | 'health', string]> {
    return this.db
      .prepare(
        `SELECT n.server_id, n.stream, n.night FROM json_each(?) AS wanted CROSS JOIN stream_nights n
         WHERE n.server_id = wanted.value AND n.night BETWEEN ? AND ?`,
      )
      .raw()
      .iterate(JSON.stringify(serverIds), from, to) as IterableIterator<[string, 'maintenance' | 'health', string]>;
  }

  deleteOlderThan(night: string): number {
    return this.db.transaction(
      () =>
        this.db.prepare('DELETE FROM backup_nights WHERE night < ?').run(night).changes +
        this.db.prepare('DELETE FROM stream_nights WHERE night < ?').run(night).changes,
    )();
  }
}
