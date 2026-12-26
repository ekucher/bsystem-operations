import type { Statement } from 'better-sqlite3';
import { isGroupDestination, type Destination, type StaticDestination } from './alertChannels.js';
import type { AlertGroup } from './alertGroups.js';
import { assertWritable, type Db } from './db.js';
import { compactPayload, MAX_PAYLOAD_BYTES } from './eventPayload.js';
import { FILES_DIFFER_WORDS } from './eventText.js';
import { classifyEvent, EVENT_STREAMS, eventTime, isSuccessfulBackup, type EventStream } from './eventStream.js';
import { NightWriter } from './nightStore.js';
import { generateApiKey, hashSecret, hashesMatch } from './crypto.js';
import type {
  AdminActionType,
  EventCategory,
  EventPayload,
  ProductType,
  ServerStatus,
  Severity,
  UserRole,
  UserSettingsPatch,
} from './schemas.js';

export interface ServerRow {
  id: string;
  institution_code: string;
  // Відома лише серверам, підключеним за кодом (див. enrollmentCodes.ts).
  institution_name: string | null;
  registered_by_code: number;
  product_type: ProductType;
  hostname: string;
  status: ServerStatus;
  api_key_hash: string | null;
  // Відкрито видачу ключа до цього часу; NULL — видачу закрито.
  key_issue_until: string | null;
  // NULL — агент профілю не повідомляв, тобто always-on.
  server_profile: string | null;
  // Перший сигнал після перерви, довшої за вікно зв'язку.
  online_since: string | null;
  enrollment_claim_hash: string | null;
  bravo_version: string | null;
  created_at: string;
  approved_at: string | null;
  last_seen_at: string | null;
  last_heartbeat_at: string | null;
  last_backup_ok_at: string | null;
  parts_baseline_from: string | null;
}

// Службові рядки offline_alerts; monitor-check видаляє й deploy/restore.sh.
const MONITOR_CHECK = 'monitor-check';
const MONITOR_SETTLING = 'monitor-settling';

export interface AlertChannelSetting {
  enabled: boolean;
  updatedAt: string;
  updatedBy: string;
}

export interface AdminActionRow {
  id: number;
  action: AdminActionType;
  // NULL — дія над закладом або тегом.
  server_id: string | null;
  institution_code: string | null;
  admin_user_id: string;
  reason: string | null;
  created_at: string;
}

// Заявки створює будь-хто з bootstrap-секретом, спільним для всіх
// серверів: без межі витік секрету дав би заповнити базу й огляд.
export const MAX_PENDING_SERVERS = 100;

// Скільки після approve/reissue агент може отримати ключ (див. issueApiKey).
export const KEY_ISSUE_WINDOW_MS = 24 * 60 * 60 * 1000;

// Спільне для огляду та ретенції визначення «останньої події потоку».
// Параметри CTE — значення EVENT_STREAMS.
const LATEST_EVENTS_CTE = `WITH streams(stream) AS (VALUES ${EVENT_STREAMS.map(() => '(?)').join(', ')})`;
const LATEST_EVENTS_FROM = `FROM servers s
  CROSS JOIN streams
  CROSS JOIN events e
  WHERE e.id = (
    SELECT e2.id FROM events e2
    WHERE e2.server_id = s.id AND e2.stream = streams.stream
    ORDER BY COALESCE(e2.occurred_at, e2.created_at) DESC, e2.created_at DESC, e2.id DESC
    LIMIT 1
  )`;

export interface EventRow {
  id: number;
  server_id: string;
  category: string;
  severity: Severity;
  payload: string;
  created_at: string;
  event_id: string | null;
  occurred_at: string | null;
  stream: EventStream;
}

export interface UserRow {
  id: string;
  username: string;
  password_hash: string;
  role: UserRole;
  created_at: string;
  // NULL — обліковий запис чинний.
  disabled_at: string | null;
}

export interface SessionWithUser {
  token_hash: string;
  expires_at: string;
  user: UserRow;
}

// Allow-list for anything a ServerRow-shaped object ships to an HTTP
// response. api_key_hash / enrollment_claim_hash deliberately have no
// counterpart here — a server row must never be spread directly into
// res.json() (see routes/admin.ts), or a hash leaks to whoever can read
// that endpoint.
export interface PublicServer {
  id: string;
  institution_code: string;
  institution_name: string | null;
  registered_by_code: boolean;
  product_type: ProductType;
  hostname: string;
  status: ServerStatus;
  bravo_version: string | null;
  created_at: string;
  approved_at: string | null;
  last_seen_at: string | null;
  last_heartbeat_at: string | null;
  last_backup_ok_at: string | null;
  key_issue_until: string | null;
  // NULL — агент профілю не повідомляв, тобто always-on.
  server_profile: string | null;
  // Перший сигнал після перерви, довшої за вікно зв'язку.
  online_since: string | null;
}

export function toPublicServer(server: ServerRow): PublicServer {
  return {
    id: server.id,
    institution_code: server.institution_code,
    institution_name: server.institution_name,
    registered_by_code: server.registered_by_code === 1,
    product_type: server.product_type,
    hostname: server.hostname,
    status: server.status,
    bravo_version: server.bravo_version,
    created_at: server.created_at,
    approved_at: server.approved_at,
    last_seen_at: server.last_seen_at,
    last_heartbeat_at: server.last_heartbeat_at,
    last_backup_ok_at: server.last_backup_ok_at,
    key_issue_until: server.key_issue_until,
    server_profile: server.server_profile,
    online_since: server.online_since,
  };
}

export class OperationsRepository {
  private nightWriter: NightWriter | undefined;

  constructor(
    private readonly db: Db,
    private readonly keyIssueWindowMs: number = KEY_ISSUE_WINDOW_MS,
    private readonly signalGapMs: number = 2 * 60 * 60 * 1000,
    private readonly eventRetentionDays: number = 90,
  ) {}

  private keyIssueUntil(now: string): string {
    return new Date(Date.parse(now) + this.keyIssueWindowMs).toISOString();
  }

  // Idempotent by design: an agent that retries POST /enroll after a
  // network hiccup must not create a second row or reset an
  // already-approved server back to pending.
  //
  // D6 fix: identity fields (hostname/institutionCode) are only mutable
  // while the row is still 'pending' — an agent correcting its own
  // not-yet-approved enrollment. Once 'approved' or 'revoked', a repeat
  // POST /enroll must not silently rewrite identity; the caller gets
  // back `outcome: 'locked'` and does nothing to the row. This is the
  // safe-default choice for D6 (reject, don't allow claim-gated
  // identity edits post-approval) — simpler, and an admin action
  // (revoke+reissue) is the correct path for a genuinely re-hostnamed
  // server.
  //
  // A1-A3 (Wave 2, fixing PR #2 review finding P1 — repository.ts:148):
  // `input.claim` is generated by the CALLING AGENT, never by this
  // method. The old behavior rotated (regenerated) the claim hash on
  // every call for an existing 'pending' row and handed the new
  // plaintext back to WHOEVER called POST /enroll — which meant knowing
  // only the fleet-wide bootstrap secret plus a victim's serverId (both
  // visible to any agent/admin/viewer) was enough to mint a fresh, valid
  // claim for someone else's in-flight enrollment and steal their
  // approved key. There is no rotation path left:
  //   - No existing row: the presented claim is trusted on first sight —
  //     this is the same trust boundary POST /enroll always had (the
  //     bootstrap secret + a self-chosen serverId), just extended to
  //     "and a self-chosen claim", which the caller is what mints
  //     serverId already.
  //   - Existing 'pending' row: the presented claim MUST hash to the
  //     already-stored `enrollment_claim_hash` (or the row was somehow
  //     left without one — defensively treated the same as mismatch,
  //     see the schema/migration for why this shouldn't happen in
  //     practice) for the call to be treated as the same agent
  //     idempotently re-POSTing (metadata update allowed). A different
  //     claim for the same pending serverId is the takeover attempt
  //     this fix closes — `outcome: 'claim_mismatch'`, no mutation.
  //   - Existing 'approved'/'revoked' row: unchanged from D6 —
  //     `outcome: 'locked'`, no mutation, regardless of claim.
  //
  // A7: lost-response recovery is now simpler than D1's rotate-on-retry
  // scheme — the agent already generated its claim locally, so it just
  // re-POSTs the SAME serverId + SAME claim + SAME metadata, which lands
  // in the 'updated' (idempotent, claim matched) branch below.
  upsertPendingServer(input: {
    id: string;
    institutionCode: string;
    productType: ProductType;
    hostname: string;
    claim: string;
    now: string;
  }):
    | { outcome: 'created' | 'updated'; server: ServerRow }
    | { outcome: 'locked'; server: ServerRow }
    | { outcome: 'pending_limit' }
    | { outcome: 'claim_mismatch'; server: ServerRow } {
    const existing = this.getServer(input.id);
    if (existing && existing.status !== 'pending') {
      return { outcome: 'locked', server: existing };
    }
    const claimHash = hashSecret(input.claim);
    if (existing) {
      if (!hashesMatch(claimHash, existing.enrollment_claim_hash)) {
        return { outcome: 'claim_mismatch', server: existing };
      }
      this.db
        .prepare('UPDATE servers SET hostname = ?, institution_code = ?, product_type = ? WHERE id = ?')
        .run(input.hostname, input.institutionCode, input.productType, input.id);
      return { outcome: 'updated', server: this.getServer(input.id)! };
    }
    const { pending } = this.db.prepare("SELECT COUNT(*) AS pending FROM servers WHERE status = 'pending'").get() as {
      pending: number;
    };
    if (pending >= MAX_PENDING_SERVERS) {
      return { outcome: 'pending_limit' };
    }
    this.db
      .prepare(
        `INSERT INTO servers (id, institution_code, product_type, hostname, status, created_at, enrollment_claim_hash)
         VALUES (?, ?, ?, ?, 'pending', ?, ?)`,
      )
      .run(input.id, input.institutionCode, input.productType, input.hostname, input.now, claimHash);
    return { outcome: 'created', server: this.getServer(input.id)! };
  }

  getServer(id: string): ServerRow | undefined {
    return this.db.prepare('SELECT * FROM servers WHERE id = ?').get(id) as ServerRow | undefined;
  }

  listServers(): ServerRow[] {
    return this.db.prepare('SELECT * FROM servers ORDER BY created_at DESC').all() as ServerRow[];
  }

  // Підтвердження ключа не створює — лише відкриває його видачу. Сам ключ
  // народжується в issueApiKey, коли по нього приходить агент.
  approveServer(id: string, now: string): ServerRow | undefined {
    this.db
      .prepare(
        `UPDATE servers
         SET status = 'approved', api_key_hash = NULL, key_issue_until = ?, approved_at = ?
         WHERE id = ? AND status = 'pending'`,
      )
      .run(this.keyIssueUntil(now), now, id);
    return this.getServer(id);
  }

  // Wave-2 C3: approveServer + its audit row, atomically. Previously
  // routes/admin.ts called repository.approveServer(...) and then
  // repository.recordAdminAction(...) as two independent statements — if
  // the second one failed (constraint violation, disk full, etc.) after
  // the first already committed, the server would end up 'approved' with
  // no audit trail at all, a silent gap in exactly the accountability
  // this hardening effort is meant to guarantee. Wrapping both in one
  // db.transaction() (same pattern migrations.ts already uses) means
  // either both persist or neither does.
  approveServerWithAudit(input: {
    id: string;
    adminUserId: string;
    now: string;
  }): ServerRow | undefined {
    const run = this.db.transaction(() => {
      const server = this.approveServer(input.id, input.now);
      this.recordAdminAction({
        action: 'approve',
        serverId: input.id,
        adminUserId: input.adminUserId,
        now: input.now,
      });
      return server;
    });
    return run();
  }

  // Видача ключа агенту. Відкритий ключ існує лише у відповіді, у базі —
  // тільки хеш, тож кожен виклик створює НОВИЙ ключ і скасовує попередній:
  // так агент, що не отримав відповідь, просто питає ще раз. Видачу
  // закриває перше успішне використання ключа (closeKeyIssuance) або
  // кінець вікна; далі — лише reissue адміністратора.
  //
  // Усі умови, зокрема claim, — в одному UPDATE: з двох одночасних
  // опитувань чинним лишається рівно один ключ, а revoke чи закриття
  // видачі між перевіркою й записом неможливі.
  issueApiKey(id: string, claimHash: string, now: string): string | undefined {
    const apiKey = generateApiKey();
    const { changes } = this.db
      .prepare(
        `UPDATE servers SET api_key_hash = ?
         WHERE id = ? AND status = 'approved' AND enrollment_claim_hash = ? AND key_issue_until > ?`,
      )
      .run(hashSecret(apiKey), id, claimHash, now);
    return changes > 0 ? apiKey : undefined;
  }

  closeKeyIssuance(id: string, apiKeyHash: string): void {
    this.db.prepare('UPDATE servers SET key_issue_until = NULL WHERE id = ? AND api_key_hash = ?').run(id, apiKeyHash);
  }

  findApprovedServerByApiKeyHash(hash: string): ServerRow | undefined {
    return this.db
      .prepare("SELECT * FROM servers WHERE api_key_hash = ? AND status = 'approved'")
      .get(hash) as ServerRow | undefined;
  }

  // D4: admin-initiated revoke. Valid from 'pending' (reject an
  // enrollment outright) or 'approved' (shut off an active agent) — not
  // from 'revoked' (no-op, the caller should treat that as 409). Clears
  // api_key_hash and closes key issuance, so nothing the server holds
  // authenticates or can be exchanged for a key while it is revoked. The
  // claim hash stays: it is the only way the same installation can pick up
  // a key if an admin deliberately restores it (reissueApiKey) — keys are
  // never shown to a human who could carry one over by hand.
  revokeServer(id: string, now: string): { changed: boolean; server: ServerRow | undefined } {
    return this.db.transaction(() => {
      const result = this.db
        .prepare(
          `UPDATE servers
           SET status = 'revoked', api_key_hash = NULL, key_issue_until = NULL
           WHERE id = ? AND status IN ('pending', 'approved')`,
        )
        .run(id);
      // Інакше сервер повернувся б сам — за ще не використаним кодом.
      this.voidEnrollmentCodes(id, now);
      // Недоставлене від імені цього сервера вже не надсилається, лише
      // лишається в dashboard.
      this.db
        .prepare(
          `UPDATE notification_deliveries
           SET status = 'skipped', reason = 'revoked', next_attempt_at = NULL, completed_at = ?
           WHERE server_id = ? AND status = 'pending'`,
        )
        .run(now, id);
      return { changed: result.changes > 0, server: this.getServer(id) };
    })();
  }

  // Коди, видані цьому серверу або вже закріплені за ним.
  voidEnrollmentCodes(serverId: string, now: string): void {
    this.db
      .prepare('UPDATE enrollment_codes SET revoked_at = ? WHERE revoked_at IS NULL AND (server_id = ? OR used_server_id = ?)')
      .run(now, serverId, serverId);
  }

  // Wave-2 C3: revokeServer + its audit row, atomically. See
  // approveServerWithAudit's comment for why this must be one
  // transaction rather than two independent statements.
  revokeServerWithAudit(input: {
    id: string;
    adminUserId: string;
    reason?: string;
    now: string;
  }): { changed: boolean; server: ServerRow | undefined } {
    const run = this.db.transaction(() => {
      const result = this.revokeServer(input.id, input.now);
      if (result.changed) {
        this.recordAdminAction({
          action: 'revoke',
          serverId: input.id,
          adminUserId: input.adminUserId,
          reason: input.reason,
          now: input.now,
        });
      }
      return result;
    });
    return run();
  }

  // D4: admin-initiated reissue — for an 'approved' server (compromised or
  // lost key, expired issue window) or a deliberate un-revoke. The old key
  // stops working immediately; the agent collects a new one through the
  // same issueApiKey path as after approve. Refuses a server without a
  // claim hash (revoked before migration 10): nobody could ever collect
  // the key.
  //
  // approved_at лишається від першого підтвердження: це точка відліку
  // зв'язку та простроченого бекапу, а перевидача ключа — не сигнал сервера.
  reissueApiKey(id: string, now: string): { changed: boolean; server: ServerRow | undefined } {
    const result = this.db
      .prepare(
        `UPDATE servers
         SET status = 'approved', api_key_hash = NULL, key_issue_until = ?, approved_at = COALESCE(approved_at, ?)
         WHERE id = ? AND status IN ('approved', 'revoked') AND enrollment_claim_hash IS NOT NULL`,
      )
      .run(this.keyIssueUntil(now), now, id);
    return { changed: result.changes > 0, server: this.getServer(id) };
  }

  // Wave-2 C3: reissueApiKey + its audit row, atomically. See
  // approveServerWithAudit's comment for why this must be one
  // transaction rather than two independent statements.
  reissueApiKeyWithAudit(input: {
    id: string;
    adminUserId: string;
    reason?: string;
    now: string;
  }): { changed: boolean; server: ServerRow | undefined } {
    const run = this.db.transaction(() => {
      const result = this.reissueApiKey(input.id, input.now);
      if (result.changed) {
        this.recordAdminAction({
          action: 'reissue',
          serverId: input.id,
          adminUserId: input.adminUserId,
          reason: input.reason,
          now: input.now,
        });
      }
      return result;
    });
    const result = run();
    // Прострочений ключ зник без жодного сигналу від сервера.
    this.afterReport(input.id, input.now);
    return result;
  }

  // ===== D4: admin action audit trail =====

  recordAdminAction(input: {
    action: AdminActionType;
    serverId?: string;
    institutionCode?: string;
    adminUserId: string;
    reason?: string;
    now: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO admin_actions (action, server_id, institution_code, admin_user_id, reason, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(input.action, input.serverId ?? null, input.institutionCode ?? null, input.adminUserId, input.reason ?? null, input.now);
  }

  listAdminActions(serverId: string, limit = 50): AdminActionRow[] {
    return this.db
      .prepare('SELECT * FROM admin_actions WHERE server_id = ? ORDER BY created_at DESC, id DESC LIMIT ?')
      .all(serverId, limit) as AdminActionRow[];
  }

  // `reportedAt` — коли агент склав повідомлення. Подія з його черги може
  // надійти після новішого heartbeat; вона доводить зв'язок, але її версія
  // та профіль новіших не замінюють. Час ведеться окремо для кожного поля:
  // повідомлення без профілю не робить застарілим той, що ще в черзі.
  touchLastSeen(
    id: string,
    now: string,
    agent: { bravoVersion?: string; serverProfile?: string } = {},
    reportedAt?: string,
  ): void {
    this.db
      .prepare(
        `UPDATE servers
         SET online_since = CASE WHEN online_since IS NULL OR last_seen_at IS NULL OR last_seen_at < @gapStart THEN @now ELSE online_since END,
             last_seen_at = @now,
             bravo_version = CASE WHEN @version IS NULL OR bravo_version_at > @reportedAt THEN bravo_version ELSE @version END,
             bravo_version_at = CASE WHEN @version IS NULL OR bravo_version_at > @reportedAt THEN bravo_version_at ELSE @reportedAt END,
             server_profile = CASE WHEN @profile IS NULL OR server_profile_at > @reportedAt THEN server_profile ELSE @profile END,
             server_profile_at = CASE WHEN @profile IS NULL OR server_profile_at > @reportedAt THEN server_profile_at ELSE @reportedAt END
         WHERE id = @id`,
      )
      .run({
        gapStart: new Date(Date.parse(now) - this.signalGapMs).toISOString(),
        now,
        reportedAt: eventTime(reportedAt, now),
        version: agent.bravoVersion ?? null,
        profile: agent.serverProfile ?? null,
        id,
      });
    this.afterReport(id, now);
  }

  touchHeartbeat(id: string, now: string, agent: { bravoVersion?: string; serverProfile?: string } = {}): void {
    this.db.transaction(() => {
      this.touchLastSeen(id, now, agent);
      this.db.prepare('UPDATE servers SET last_heartbeat_at = ? WHERE id = ?').run(now, id);
    })();
  }

  // E5: idempotent when `eventId` is supplied — a retried POST for the
  // same (serverId, eventId) hits the partial unique index added in
  // migration 7 and is silently ignored (ON CONFLICT ... DO NOTHING)
  // rather than duplicated; the caller (routes/events.ts) still returns
  // 202 either way; it has no way to distinguish "inserted" from
  // "already had this one" and doesn't need to. `occurredAt` is optional
  // (E7) — older agents/events without it leave the column NULL.
  insertEvent(input: {
    serverId: string;
    category: string;
    severity: Severity;
    payload: EventPayload | Record<string, never>;
    now: string;
    eventId?: string;
    occurredAt?: string;
    maxPayloadBytes?: number;
  }): void {
    // Потік і успіх копії визначає повна подія, зберігається — вкорочена.
    const payload = input.payload as EventPayload;
    const stream = classifyEvent(input.category, input.severity, payload);
    const occurredAt = input.occurredAt ? eventTime(input.occurredAt, input.now) : null;
    this.db.transaction(() => {
      const { changes, lastInsertRowid } = this.db
        .prepare(
          `INSERT INTO events (server_id, category, severity, payload, created_at, event_id, occurred_at, stream)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (server_id, event_id) WHERE event_id IS NOT NULL DO NOTHING`,
        )
        .run(
          input.serverId,
          input.category,
          input.severity,
          compactPayload(payload, input.maxPayloadBytes ?? MAX_PAYLOAD_BYTES),
          input.now,
          input.eventId ?? null,
          occurredAt,
          stream,
        );
      if (changes === 0) {
        return;
      }
      const at = occurredAt ?? eventTime(null, input.now);
      if (isSuccessfulBackup(stream, input.severity, payload)) {
        // Окремо від events: ретенція не стирає час останнього бекапу, а
        // запізнілий старий успіх не відсуває його назад.
        this.db
          .prepare(
            `UPDATE servers SET last_backup_ok_at = ?
             WHERE id = ? AND (last_backup_ok_at IS NULL OR last_backup_ok_at < ?)`,
          )
          .run(at, input.serverId, at);
      }
      this.nightWriter ??= new NightWriter(this.db, this.eventRetentionDays);
      this.nightWriter.record(
        { id: Number(lastInsertRowid), serverId: input.serverId, stream, severity: input.severity, payload, at },
        input.now,
      );
    })();
    this.afterReport(input.serverId, input.now);
  }

  // Монітор тут закриває взяті в роботу проблеми, що зникли. Його збій не має
  // відхилити подію, яку вже записано.
  onReport: ((serverId: string, now: string) => void) | undefined;

  private afterReport(serverId: string, now: string): void {
    try {
      this.onReport?.(serverId, now);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(`monitor: report follow-up failed, server=${serverId}: ${err instanceof Error ? err.message : 'unknown error'}`);
    }
  }

  // Скільки місця зайняли події сервера від `since`; 500 — рядок без тіла
  // разом з індексами. Рахується за базою, тож перезапуск не обнуляє.
  storedEventBytes(serverId: string, since: string): number {
    const { bytes } = this.db
      .prepare(
        'SELECT COALESCE(SUM(octet_length(payload) + 500), 0) AS bytes FROM events WHERE server_id = ? AND created_at > ?',
      )
      .get(serverId, since) as { bytes: number };
    return bytes;
  }

  listRecentEvents(serverId: string, limit: number): EventRow[] {
    return this.db
      .prepare('SELECT * FROM events WHERE server_id = ? ORDER BY COALESCE(occurred_at, created_at) DESC, id DESC LIMIT ?')
      .all(serverId, limit) as EventRow[];
  }

  // Retention (grilling Q15: keep 90 days of history). Returns the
  // deleted row count so the caller can log it rather than delete
  // silently.
  //
  // Остання подія кожного потоку кожного сервера не видаляється хоч би як
  // давно вона була: інакше незакрита ERROR зникла б з огляду сама.
  deleteEventsOlderThan(cutoffIso: string): number {
    const result = this.db
      .prepare(
        `DELETE FROM events WHERE created_at < ? AND id NOT IN (
           ${LATEST_EVENTS_CTE}
           SELECT e.id ${LATEST_EVENTS_FROM}
         )`,
      )
      .run(cutoffIso, ...EVENT_STREAMS);
    return result.changes;
  }

  // Остання подія кожного потоку (див. eventStream.ts) — для всього флоту
  // або для одного сервера. «Остання» = та, що пізніше СТАЛАСЬ
  // (occurred_at), а не пізніше надійшла: outbox агента може доставити
  // стару помилку після новішого успіху. Обхід іде від servers × потоки з
  // одним пошуком в idx_events_server_stream_time на пару; корельований
  // підзапит від кожного рядка events на 90 днях історії 50 серверів
  // блокував би event loop на кожному опитуванні dashboard.
  private latestEventPerStream(serverId: string | null): EventRow[] {
    return this.db
      .prepare(
        `${LATEST_EVENTS_CTE}
         SELECT e.* ${LATEST_EVENTS_FROM} AND (? IS NULL OR s.id = ?)`,
      )
      .all(...EVENT_STREAMS, serverId, serverId) as EventRow[];
  }

  // Те саме станом на момент у минулому.
  listLatestEventPerStreamBefore(before: string, serverId: string | null = null): EventRow[] {
    return this.db
      .prepare(
        `${LATEST_EVENTS_CTE}
         SELECT e.* FROM servers s CROSS JOIN streams CROSS JOIN events e
         WHERE (? IS NULL OR s.id = ?) AND e.id = (
           SELECT e2.id FROM events e2
           WHERE e2.server_id = s.id AND e2.stream = streams.stream AND COALESCE(e2.occurred_at, e2.created_at) <= ?
           ORDER BY COALESCE(e2.occurred_at, e2.created_at) DESC, e2.created_at DESC, e2.id DESC
           LIMIT 1
         )`,
      )
      .all(...EVENT_STREAMS, serverId, serverId, before) as EventRow[];
  }

  listLatestEventPerCategoryForAllServers(): EventRow[] {
    return this.latestEventPerStream(null);
  }

  listLatestEventPerCategory(serverId: string): EventRow[] {
    return this.latestEventPerStream(serverId);
  }

  // Останні події потоку, найновіші першими.
  listStreamEvents(serverId: string, stream: EventStream, before: string, limit: number): EventRow[] {
    return this.db
      .prepare(
        `SELECT * FROM events WHERE server_id = ? AND stream = ? AND COALESCE(occurred_at, created_at) <= ?
         ORDER BY COALESCE(occurred_at, created_at) DESC, created_at DESC, id DESC LIMIT ?`,
      )
      .all(serverId, stream, before, limit) as EventRow[];
  }

  private streamEventsStatement: Statement | undefined;

  // Давніші за останню подію потоку, без межі й по одній: читач зупиняється,
  // щойно знайшов потрібне.
  olderStreamEvents(serverId: string, stream: EventStream): IterableIterator<EventRow> {
    this.streamEventsStatement ??= this.db.prepare(
      `SELECT * FROM events WHERE server_id = ? AND stream = ?
       ORDER BY COALESCE(occurred_at, created_at) DESC, created_at DESC, id DESC LIMIT -1 OFFSET 1`,
    );
    return this.streamEventsStatement.iterate(serverId, stream) as IterableIterator<EventRow>;
  }

  // Події потоку пізніші за after і не пізніші за before.
  streamEventsAfter(serverId: string, stream: EventStream, after: string, before: string): EventRow[] {
    return this.db
      .prepare('SELECT * FROM events WHERE server_id = ? AND stream = ? AND COALESCE(occurred_at, created_at) > ? AND COALESCE(occurred_at, created_at) <= ?')
      .all(serverId, stream, after, before) as EventRow[];
  }

  // Номери подій, що згадують зупинку захисту BAZA, і до якої події вже
  // переглянуто: повний перегляд дорогий, а нових подій між запитами мало.
  private stops = { upTo: 0, ids: [] as number[] };

  // Такі події одного сервера, найновіші перші. Видалених за строком немає.
  bazaStops(serverId: string): EventRow[] {
    const last = this.db.prepare('SELECT MAX(id) FROM events').pluck().get() as number | null;
    if (last !== null && last > this.stops.upTo) {
      const found = this.db
        .prepare(
          `SELECT id FROM events WHERE id > ? AND id <= ? AND stream IN ('backup', 'baza_sync') AND severity <> 'SUCCESS'
             AND (${FILES_DIFFER_WORDS.map(() => 'instr(payload, ?) > 0').join(' OR ')})`,
        )
        .pluck()
        .all(this.stops.upTo, last, ...FILES_DIFFER_WORDS) as number[];
      this.stops = { upTo: last, ids: [...this.stops.ids, ...found] };
    }
    return this.stops.ids.length === 0
      ? []
      : (this.db
          .prepare(
            `SELECT * FROM events WHERE id IN (SELECT value FROM json_each(?)) AND server_id = ?
             ORDER BY COALESCE(occurred_at, created_at) DESC, id DESC`,
          )
          .all(JSON.stringify(this.stops.ids), serverId) as EventRow[]);
  }

  private healthLogWarnings: Statement | undefined;

  // Скільки попереджень лишили в журналі останні перевірки стану, найновіша
  // перша. Подій без цього числа тут немає.
  listHealthLogWarnings(serverId: string, limit: number): number[] {
    // Огляд питає про кожен сервер: запит готується один раз.
    this.healthLogWarnings ??= this.db
      .prepare(
        `SELECT CASE WHEN json_valid(payload) THEN json_extract(payload, '$.details.logWarningCount') END
         FROM events INDEXED BY idx_events_health_log WHERE server_id = ? AND stream = 'health'
         ORDER BY COALESCE(occurred_at, created_at) DESC, created_at DESC, id DESC LIMIT ?`,
      )
      .pluck();
    return this.healthLogWarnings
      .all(serverId, limit)
      .filter((logged): logged is number => Number.isInteger(logged));
  }

  // Остання Health-подія зі знімком служб: подія «недоступне середовище»
  // знімка не несе, але попередній відомий стан служб від цього не зникає.
  getLatestServicesEvent(serverId: string, before = '9'): EventRow | undefined {
    return this.db
      .prepare(
        `SELECT * FROM events
         WHERE server_id = ? AND stream = 'health' AND COALESCE(occurred_at, created_at) <= ?
           AND CASE WHEN json_valid(payload) THEN json_type(payload, '$.services') = 'array' ELSE 0 END
         ORDER BY COALESCE(occurred_at, created_at) DESC, created_at DESC, id DESC
         LIMIT 1`,
      )
      .get(serverId, before) as EventRow | undefined;
  }

  // ===== Etap 3: local accounts / sessions =====

  createUser(input: { id: string; username: string; passwordHash: string; role: UserRole; now: string }): UserRow {
    this.db
      .prepare(
        `INSERT INTO users (id, username, password_hash, role, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(input.id, input.username, input.passwordHash, input.role, input.now);
    return this.getUserByUsername(input.username)!;
  }

  getUserByUsername(username: string): UserRow | undefined {
    return this.db.prepare('SELECT * FROM users WHERE username = ?').get(username) as UserRow | undefined;
  }

  getUserById(id: string): UserRow | undefined {
    return this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined;
  }

  getUserSettings(id: string): Record<string, unknown> {
    const { settings } = this.db.prepare('SELECT settings FROM users WHERE id = ?').get(id) as { settings: string };
    return JSON.parse(settings) as Record<string, unknown>;
  }

  // Накладається поле за полем: дві вкладки не стирають змін одна одної.
  updateUserSettings(id: string, patch: UserSettingsPatch): void {
    this.db.transaction(() => {
      const merged = Object.entries({ ...this.getUserSettings(id), ...patch }).filter(([, value]) => value !== null && value !== undefined);
      this.db.prepare('UPDATE users SET settings = ? WHERE id = ?').run(JSON.stringify(Object.fromEntries(merged)), id);
    })();
  }

  listUsers(): UserRow[] {
    return this.db.prepare('SELECT * FROM users ORDER BY username').all() as UserRow[];
  }

  // Новий пароль знову вмикає вимкнений запис; усі чинні сесії завершуються.
  setUserPassword(id: string, passwordHash: string): void {
    this.db.transaction(() => {
      this.db.prepare('UPDATE users SET password_hash = ?, disabled_at = NULL WHERE id = ?').run(passwordHash, id);
      this.deleteSessionsByUserId(id);
    })();
  }

  // Заборона вимкнути останнього чинного адміністратора — в одній
  // транзакції зі зміною, щоб два одночасні виклики не вимкнули обох.
  disableUser(id: string, now: string): 'disabled' | 'last_admin' {
    const run = this.db.transaction((): 'disabled' | 'last_admin' => {
      const user = this.getUserById(id)!;
      if (user.role === 'admin' && user.disabled_at === null) {
        const { others } = this.db
          .prepare("SELECT COUNT(*) AS others FROM users WHERE role = 'admin' AND disabled_at IS NULL AND id <> ?")
          .get(id) as { others: number };
        if (others === 0) {
          return 'last_admin';
        }
      }
      this.db.prepare('UPDATE users SET disabled_at = COALESCE(disabled_at, ?) WHERE id = ?').run(now, id);
      this.deleteSessionsByUserId(id);
      return 'disabled';
    });
    return run.immediate();
  }

  private deleteSessionsByUserId(userId: string): void {
    this.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  }

  createSession(input: { tokenHash: string; userId: string; now: string; expiresAt: string }): void {
    this.db
      .prepare(
        `INSERT INTO sessions (token_hash, user_id, created_at, expires_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(input.tokenHash, input.userId, input.now, input.expiresAt);
  }

  // Expiry is checked here (not left to the caller) so every call site
  // gets the same "expired session behaves like no session" semantics —
  // an expired row is treated as absent rather than silently trusted.
  getSessionByTokenHash(tokenHash: string, nowIso: string): SessionWithUser | undefined {
    const row = this.db
      .prepare(
        `SELECT s.token_hash, s.expires_at, u.id as user_id, u.username, u.password_hash, u.role, u.created_at as user_created_at
         FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ? AND s.expires_at > ? AND u.disabled_at IS NULL`,
      )
      .get(tokenHash, nowIso) as
      | {
          token_hash: string;
          expires_at: string;
          user_id: string;
          username: string;
          password_hash: string;
          role: UserRole;
          user_created_at: string;
        }
      | undefined;
    if (!row) {
      return undefined;
    }
    return {
      token_hash: row.token_hash,
      expires_at: row.expires_at,
      user: {
        id: row.user_id,
        username: row.username,
        password_hash: row.password_hash,
        role: row.role,
        created_at: row.user_created_at,
        disabled_at: null,
      },
    };
  }

  deleteSessionByTokenHash(tokenHash: string): void {
    this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
  }

  deleteExpiredSessions(nowIso: string): number {
    const result = this.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(nowIso);
    return result.changes;
  }

  // ===== Сповіщення: вибір каналів і мітки доставки =====

  private channelSettings: Statement | undefined;

  listAlertChannelSettings(): Map<string, AlertChannelSetting> {
    this.channelSettings ??= this.db.prepare(
      `SELECT c.channel, c.enabled, c.updated_at, u.username
       FROM alert_channels c JOIN users u ON u.id = c.updated_by`,
    );
    const rows = this.channelSettings.all() as Array<{ channel: string; enabled: number; updated_at: string; username: string }>;
    return new Map(
      rows.map((r) => [r.channel, { enabled: r.enabled === 1, updatedAt: r.updated_at, updatedBy: r.username }]),
    );
  }

  // Канал, якого не чіпали, увімкнено; видаленої групи вже немає.
  isAlertChannelEnabled(channel: Destination): boolean {
    if (isGroupDestination(channel)) {
      return this.db.prepare('SELECT 1 FROM alert_groups WHERE destination = ? AND enabled = 1').get(channel) !== undefined;
    }
    return this.listAlertChannelSettings().get(channel)?.enabled !== false;
  }

  setAlertChannelEnabled(channel: StaticDestination, enabled: boolean, userId: string, now: string): void {
    this.db
      .prepare(
        `INSERT INTO alert_channels (channel, enabled, updated_at, updated_by) VALUES (?, ?, ?, ?)
         ON CONFLICT (channel) DO UPDATE SET
           enabled = excluded.enabled, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
      )
      .run(channel, enabled ? 1 : 0, now, userId);
  }

  private alertGroups: Statement | undefined;

  // Черга питає щосекунди: запит готується один раз.
  listAlertGroups(): AlertGroup[] {
    this.alertGroups ??= this.db.prepare(
      `SELECT g.id, g.destination, g.name, g.enabled, g.messenger, g.address, g.level, g.connection, g.all_servers,
              g.updated_at AS updatedAt, u.username AS updatedBy,
              (SELECT json_group_array(t.tag_id) FROM alert_group_tags t WHERE t.group_id = g.id) AS tags
       FROM alert_groups g JOIN users u ON u.id = g.updated_by ORDER BY g.created_at, g.rowid`,
    );
    const rows = this.alertGroups.all() as Array<
      Omit<AlertGroup, 'enabled' | 'connection' | 'tagIds'> & {
        enabled: number;
        connection: number;
        all_servers: number;
        tags: string;
      }
    >;
    return rows.map(({ all_servers: allServers, tags, ...row }) => ({
      ...row,
      enabled: row.enabled === 1,
      connection: row.connection === 1,
      tagIds: allServers === 1 ? null : (JSON.parse(tags) as string[]),
    }));
  }

  // Кожна зміна дає новий updated_at, навіть у ту саму мілісекунду: за ним PUT
  // помічає, що групу вже змінив хтось інший.
  touchAlertGroup(id: string, adminUserId: string, now: string): void {
    const previous = this.db.prepare('SELECT updated_at FROM alert_groups WHERE id = ?').pluck().get(id) as string;
    const at = previous < now ? now : new Date(Date.parse(previous) + 1).toISOString();
    this.db.prepare('UPDATE alert_groups SET updated_at = ?, updated_by = ? WHERE id = ?').run(at, adminUserId, id);
  }

  // Коди закладів, що мають хоч один тег групи.
  alertGroupInstitutions(groupId: string): Set<string> {
    return new Set(
      this.db
        .prepare(
          `SELECT DISTINCT i.institution_code FROM alert_group_tags t JOIN institution_tags i ON i.tag_id = t.tag_id
           WHERE t.group_id = ?`,
        )
        .pluck()
        .all(groupId) as string[],
    );
  }

  // Відправка, розпочата до видалення групи чи зміни її адреси, лишає свій
  // слід уже після нього.
  removeAlertGroupLeftovers(): void {
    for (const table of ['offline_alerts', 'channel_slots']) {
      this.db
        .prepare(`DELETE FROM ${table} WHERE instr(channel, ':') > 0 AND channel NOT IN (SELECT destination FROM alert_groups)`)
        .run();
    }
  }

  // server_id → коли в цей канал сповіщено про поточний офлайн-епізод.
  listOfflineAlerts(channel: Destination): Map<string, string> {
    const rows = this.db.prepare('SELECT server_id, alerted_at FROM offline_alerts WHERE channel = ?').all(channel) as Array<{
      server_id: string;
      alerted_at: string;
    }>;
    return new Map(rows.map((r) => [r.server_id, r.alerted_at]));
  }

  markOfflineAlerted(channel: Destination, id: string, now: string): void {
    this.db
      .prepare(
        `INSERT INTO offline_alerts (server_id, channel, alerted_at) VALUES (?, ?, ?)
         ON CONFLICT (server_id, channel) DO UPDATE SET alerted_at = excluded.alerted_at`,
      )
      .run(id, channel, now);
  }

  clearOfflineAlert(channel: Destination, id: string): void {
    this.db.prepare('DELETE FROM offline_alerts WHERE server_id = ? AND channel = ?').run(id, channel);
  }

  clearOfflineAlerts(channel: Destination): void {
    this.db.prepare('DELETE FROM offline_alerts WHERE channel = ?').run(channel);
  }

  assertWritable(): void {
    assertWritable(this.db);
  }

  // Коли монітор востаннє перевіряв сервери і, якщо він саме чекає, поки
  // вони озвуться, — від якого часу. Живе службовими рядками
  // offline_alerts, а не в новій таблиці: міграція закрила б відкат на
  // попередню версію, а рядок із невідомим каналом вона просто не помічає.
  // Без серверів рядків немає, але тоді й сповіщати нема про кого.
  lastMonitorCheck(): { at: string; settlingSince: string | null } | null {
    const time = (key: string): string | null => {
      const row = this.db.prepare('SELECT alerted_at FROM offline_alerts WHERE channel = ?').get(key) as
        | { alerted_at: string }
        | undefined;
      return row?.alerted_at ?? null;
    };
    const at = time(MONITOR_CHECK);
    return at === null ? null : { at, settlingSince: time(MONITOR_SETTLING) };
  }

  saveMonitorCheck(now: string, settlingSince: string | null = null): void {
    const save = this.db.prepare(
      'INSERT INTO offline_alerts (server_id, channel, alerted_at) SELECT id, ?, ? FROM servers LIMIT 1',
    );
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM offline_alerts WHERE channel IN (?, ?)').run(MONITOR_CHECK, MONITOR_SETTLING);
      save.run(MONITOR_CHECK, now);
      if (settlingSince !== null) {
        save.run(MONITOR_SETTLING, settlingSince);
      }
    })();
  }
}
