import type { Statement } from 'better-sqlite3';
import type { DeliveryFailure, Destination } from './alertChannels.js';
import type { Db } from './db.js';
import { eventTime } from './eventStream.js';
import type { DigestItem, Message, Sender } from './notificationMessage.js';
import type { NotificationListQuery, NotificationRequest, NotificationStatus, Severity } from './schemas.js';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

// Довше месенджеру повідомлення не пропонуємо.
export const GIVE_UP_MS = 72 * HOUR_MS;
// Успіх, старший за добу, нікому вже не потрібен: лише зберігається.
export const STALE_SUCCESS_MS = 24 * HOUR_MS;
// Стільки повідомлень одного сервера йде в канал за годину; решта — зведенням.
export const HOURLY_LIMIT = 30;
// Коли межу вичерпано, CRITICAL іде й далі, окремими повідомленнями, поки їх
// за годину не стало стільки. Лише понад це вони потрапляють у зведення.
export const CRITICAL_HOURLY_LIMIT = 30;
export const DIGEST_INTERVAL_MS = 15 * MINUTE_MS;
export const PACE_MS = 2_000;
// Оренда каналу на час відправки: довша за найдовшу (Viber — два запити по
// 10 с). Якщо процес упав посеред неї, повідомлення піде ще раз.
export const LEASE_MS = MINUTE_MS;

export type SkipReason = 'over_limit' | 'channel_off' | 'stale' | 'revoked';

export interface Job {
  channel: Destination;
  serverId: string;
  // Кілька — зведення понад ліміт.
  deliveryIds: number[];
  attempts: number;
  content: { kind: 'message'; message: Message } | { kind: 'digest'; sender: Sender; items: DigestItem[] };
}

export interface Failure {
  reason: DeliveryFailure;
  httpStatus: number | null;
  // Коли повторити це повідомлення і коли каналом можна писати знову.
  retryAt: number;
  channelAt: number;
}

export interface NotificationView {
  id: number;
  notificationId: string;
  serverId: string;
  institutionName: string | null;
  institutionCode: string;
  hostname: string;
  route: string;
  severity: Severity;
  title: string;
  text: string;
  test: boolean;
  bravoVersion: string | null;
  occurredAt: string;
  receivedAt: string;
  status: NotificationStatus;
  deliveries: Array<{
    channel: string;
    // Назва групи колег; null — спільний канал або групу вже видалено.
    groupName: string | null;
    status: 'pending' | 'delivered' | 'failed' | 'skipped';
    // expired — строк минув раніше, ніж дійшло до першої спроби.
    reason: DeliveryFailure | SkipReason | 'expired' | null;
    httpStatus: number | null;
    attempts: number;
    nextAttemptAt: string | null;
    completedAt: string | null;
  }>;
}

// Рядок, який час надсилати. last_attempt_at із майбутнього лишив хибний
// годинник: така пауза не діє. Параметри — двічі поточний час.
const DUE_SQL = `d.status = 'pending' AND (d.next_attempt_at IS NULL OR d.next_attempt_at <= ? OR d.last_attempt_at > ?)`;

const iso = (ms: number): string => new Date(ms).toISOString();

// skipped не рахується: якщо, крім нього, нічого немає — повідомлення лише
// збережено.
const count = (status: string): string =>
  `(SELECT COUNT(*) FROM notification_deliveries d WHERE d.notification_id = n.id AND d.status = '${status}')`;
const STATUS_SQL = `CASE
  WHEN ${count('pending')} > 0 THEN 'pending'
  WHEN ${count('delivered')} > 0 AND ${count('failed')} > 0 THEN 'partial'
  WHEN ${count('delivered')} > 0 THEN 'delivered'
  WHEN ${count('failed')} > 0 THEN 'failed'
  ELSE 'stored' END`;

// Черга доставки. Усі переходи — транзакції IMMEDIATE: базу можуть
// одночасно обслуговувати кілька процесів.
export class NotificationStore {
  constructor(private readonly db: Db) {}

  // Повідомлення й рядки доставки з'являються разом або не з'являються
  // зовсім. Повтор того самого notificationId нічого не змінює.
  accept(
    serverId: string,
    input: NotificationRequest,
    destinations: Array<{ channel: Destination; enabled: boolean }>,
    now: Date,
  ): void {
    const receivedAt = now.toISOString();
    const occurredAt = eventTime(input.occurredAt, receivedAt);
    const stale = input.severity === 'SUCCESS' && now.getTime() - Date.parse(occurredAt) > STALE_SUCCESS_MS;
    this.db
      .transaction(() => {
        const { changes, lastInsertRowid } = this.db
          .prepare(
            `INSERT INTO notifications
               (server_id, notification_id, route, severity, title, text, test, bravo_version, occurred_at, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (server_id, notification_id) DO NOTHING`,
          )
          .run(
            serverId,
            input.notificationId,
            input.route,
            input.severity,
            input.title,
            input.text,
            input.test ? 1 : 0,
            input.bravoVersion || null,
            occurredAt,
            receivedAt,
          );
        if (changes === 0) {
          return;
        }
        const insert = this.db.prepare(
          `INSERT INTO notification_deliveries (notification_id, server_id, channel, status, reason, completed_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        );
        for (const { channel, enabled } of destinations) {
          const skip: SkipReason | null = !enabled ? 'channel_off' : stale ? 'stale' : null;
          insert.run(lastInsertRowid, serverId, channel, skip ? 'skipped' : 'pending', skip, skip ? receivedAt : null);
        }
      })
      .immediate();
  }

  state(serverId: string, notificationId: string): { status: NotificationStatus; receivedAt: string } | undefined {
    return this.db
      .prepare(
        `SELECT ${STATUS_SQL} AS status, n.created_at AS receivedAt FROM notifications n
         WHERE n.server_id = ? AND n.notification_id = ?`,
      )
      .get(serverId, notificationId) as { status: NotificationStatus; receivedAt: string } | undefined;
  }

  list(query: NotificationListQuery): { notifications: NotificationView[]; nextBefore: number | null } {
    const rows = this.db
      .prepare(
        `SELECT * FROM (
           SELECT n.id, n.notification_id AS notificationId, n.server_id AS serverId,
                  s.institution_name AS institutionName, s.institution_code AS institutionCode, s.hostname,
                  n.route, n.severity, n.title, n.text, n.test, n.bravo_version AS bravoVersion,
                  n.occurred_at AS occurredAt, n.created_at AS receivedAt, ${STATUS_SQL} AS status
           FROM notifications n JOIN servers s ON s.id = n.server_id
           WHERE (@serverId IS NULL OR n.server_id = @serverId) AND (@before IS NULL OR n.id < @before)
         ) WHERE @status IS NULL OR status = @status
         ORDER BY id DESC LIMIT @limit`,
      )
      .all({
        serverId: query.serverId ?? null,
        before: query.before ?? null,
        status: query.status ?? null,
        limit: query.limit + 1,
      }) as Array<Omit<NotificationView, 'deliveries' | 'test'> & { test: number }>;
    const deliveries = this.db.prepare(
      `SELECT d.channel, g.name AS groupName, d.status, d.reason, d.http_status AS httpStatus, d.attempts,
              d.next_attempt_at AS nextAttemptAt, d.completed_at AS completedAt
       FROM notification_deliveries d LEFT JOIN alert_groups g ON g.destination = d.channel
       WHERE d.notification_id = ? ORDER BY d.id`,
    );
    const page = rows.slice(0, query.limit);
    return {
      notifications: page.map((row) => ({
        ...row,
        test: row.test === 1,
        deliveries: deliveries.all(row.id) as NotificationView['deliveries'],
      })),
      nextBefore: rows.length > query.limit ? page[page.length - 1].id : null,
    };
  }

  private readonly statements = new Map<string, Statement>();

  // Для того, що черга питає щосекунди про кожен канал: запит готується один раз.
  private prepareOnce(sql: string): Statement {
    let statement = this.statements.get(sql);
    if (!statement) {
      statement = this.db.prepare(sql);
      this.statements.set(sql, statement);
    }
    return statement;
  }

  hasPending(channel: Destination): boolean {
    return (
      this.prepareOnce("SELECT 1 FROM notification_deliveries WHERE channel = ? AND status = 'pending' LIMIT 1").get(channel) !==
      undefined
    );
  }

  skipPending(channel: Destination, reason: SkipReason, now: Date): void {
    this.db
      .prepare(
        `UPDATE notification_deliveries SET status = 'skipped', reason = ?, next_attempt_at = NULL, completed_at = ?
         WHERE channel = ? AND status = 'pending'`,
      )
      .run(reason, now.toISOString(), channel);
  }

  // Наступна відправка в канал або null, якщо зараз нічого чи не час.
  // Повернене завдання вже орендує канал: інший процес його не візьме.
  // servedAt — коли сервер востаннє обслуговано (черги серверів по колу).
  claim(channel: Destination, now: Date, servedAt: (serverId: string) => number): Job | null {
    return this.db
      .transaction((): Job | null => {
        const nowIso = now.toISOString();
        this.expire(channel, now);
        // set_at з майбутнього лишив хибний годинник: така пауза не діє.
        const busy = this.prepareOnce('SELECT 1 FROM channel_slots WHERE channel = ? AND set_at <= ? AND next_at > ?').get(channel, nowIso, nowIso);
        if (busy) {
          return null;
        }
        const heads = this.prepareOnce(
          `SELECT d.server_id AS serverId, MIN(d.id) AS id FROM notification_deliveries d
           JOIN servers s ON s.id = d.server_id AND s.status = 'approved'
           WHERE d.channel = ? AND ${DUE_SQL}
           GROUP BY d.server_id`,
        ).all(channel, nowIso, nowIso) as Array<{ serverId: string; id: number }>;
        heads.sort((a, b) => servedAt(a.serverId) - servedAt(b.serverId) || a.id - b.id);
        for (const head of heads) {
          const job = this.jobFor(channel, head, now);
          if (job) {
            this.setSlot(channel, now.getTime(), now.getTime() + LEASE_MS);
            return job;
          }
        }
        return null;
      })
      .immediate();
  }

  // Строки діють на всю чергу каналу, а не лише на рядок, який саме
  // надсилають, і навіть поки канал на паузі: інакше після його відновлення
  // пішли б повідомлення багатоденної давності.
  private expire(channel: Destination, now: Date): void {
    const at = now.toISOString();
    const older = (condition: string): string =>
      `channel = ? AND status = 'pending' AND EXISTS (
         SELECT 1 FROM notifications n WHERE n.id = notification_deliveries.notification_id AND ${condition})`;
    this.prepareOnce(
      `UPDATE notification_deliveries
       SET status = 'failed', reason = COALESCE(reason, 'expired'), next_attempt_at = NULL, completed_at = ?
       WHERE ${older('n.created_at <= ?')}`,
    ).run(at, channel, iso(now.getTime() - GIVE_UP_MS));
    this.prepareOnce(
      `UPDATE notification_deliveries
       SET status = 'skipped', reason = 'stale', next_attempt_at = NULL, completed_at = ?
       WHERE ${older("n.severity = 'SUCCESS' AND n.occurred_at < ?")}`,
    ).run(at, channel, iso(now.getTime() - STALE_SUCCESS_MS));
  }

  private jobFor(channel: Destination, head: { serverId: string; id: number }, now: Date): Job | null {
    const nowIso = now.toISOString();
    const since = (ms: number): string => iso(now.getTime() - ms);
    const sent = this.db
      .prepare(
        `SELECT COUNT(*) AS total, COALESCE(SUM(n.severity = 'CRITICAL'), 0) AS critical
         FROM notification_deliveries d JOIN notifications n ON n.id = d.notification_id
         WHERE d.channel = ? AND d.server_id = ? AND d.completed_at > ? AND d.status = 'delivered'`,
      )
      .get(channel, head.serverId, since(HOUR_MS)) as { total: number; critical: number };
    if (sent.total < HOURLY_LIMIT) {
      return this.messageJob(channel, head.serverId, head.id);
    }
    const criticalAllowed = sent.critical < CRITICAL_HOURLY_LIMIT;
    if (criticalAllowed) {
      const critical = this.db
        .prepare(
          `SELECT d.id FROM notification_deliveries d JOIN notifications n ON n.id = d.notification_id
           WHERE d.channel = ? AND d.server_id = ? AND ${DUE_SQL} AND n.severity = 'CRITICAL'
           ORDER BY d.id LIMIT 1`,
        )
        .get(channel, head.serverId, nowIso, nowIso) as { id: number } | undefined;
      if (critical) {
        return this.messageJob(channel, head.serverId, critical.id);
      }
    }
    const recentDigest = this.db
      .prepare(
        `SELECT 1 FROM notification_deliveries
         WHERE channel = ? AND server_id = ? AND completed_at > ? AND reason = 'over_limit' LIMIT 1`,
      )
      .get(channel, head.serverId, since(DIGEST_INTERVAL_MS));
    if (recentDigest) {
      return null;
    }
    // CRITICAL, який лише чекає повтору, лишається окремим повідомленням.
    const rows = this.db
      .prepare(
        `SELECT d.id, d.attempts, n.severity, n.title
         FROM notification_deliveries d JOIN notifications n ON n.id = d.notification_id
         WHERE d.channel = ? AND d.server_id = ? AND d.status = 'pending' AND (n.severity <> 'CRITICAL' OR ? = 0)
         ORDER BY d.id`,
      )
      .all(channel, head.serverId, criticalAllowed ? 1 : 0) as Array<{ id: number; attempts: number } & DigestItem>;
    if (rows.length === 0) {
      return null;
    }
    const sender = this.db
      .prepare('SELECT institution_name, institution_code, hostname FROM servers WHERE id = ?')
      .get(head.serverId) as Sender;
    return {
      channel,
      serverId: head.serverId,
      deliveryIds: rows.map((row) => row.id),
      attempts: Math.max(...rows.map((row) => row.attempts)),
      content: { kind: 'digest', sender, items: rows.map(({ severity, title }) => ({ severity, title })) },
    };
  }

  private messageJob(channel: Destination, serverId: string, deliveryId: number): Job {
    const message = this.db
      .prepare(
        `SELECT s.institution_name, s.institution_code, s.hostname, n.severity, n.title, n.text, n.test, n.occurred_at,
                d.attempts
         FROM notification_deliveries d
         JOIN notifications n ON n.id = d.notification_id JOIN servers s ON s.id = d.server_id
         WHERE d.id = ?`,
      )
      .get(deliveryId) as Message & { attempts: number };
    return { channel, serverId, deliveryIds: [deliveryId], attempts: message.attempts, content: { kind: 'message', message } };
  }

  // Рядок могли закрити, поки повідомлення йшло (відкликання): доставлене
  // лишається доставленим.
  succeed(job: Job, startedAt: number, now: Date): void {
    const digest = job.content.kind === 'digest';
    const update = this.db.prepare(
      `UPDATE notification_deliveries
       SET status = ?, reason = ?, http_status = NULL, attempts = attempts + 1,
           last_attempt_at = ?, next_attempt_at = NULL, completed_at = ?
       WHERE id = ? AND status <> 'delivered'`,
    );
    const at = now.toISOString();
    this.db
      .transaction(() => {
        for (const id of job.deliveryIds) {
          update.run(digest ? 'skipped' : 'delivered', digest ? 'over_limit' : null, at, at, id);
        }
        this.setSlot(job.channel, now.getTime(), startedAt + PACE_MS);
      })
      .immediate();
  }

  // Повертає true, якщо повідомлення більше не повторюватиметься.
  fail(job: Job, failure: Failure, now: Date): boolean {
    const at = now.toISOString();
    const update = this.db.prepare(
      `UPDATE notification_deliveries
       SET attempts = attempts + 1, reason = @reason, http_status = @httpStatus, last_attempt_at = @at,
           status = CASE WHEN created.at <= @giveUp THEN 'failed' ELSE 'pending' END,
           next_attempt_at = CASE WHEN created.at <= @giveUp THEN NULL ELSE @retryAt END,
           completed_at = CASE WHEN created.at <= @giveUp THEN @at ELSE NULL END
       FROM (SELECT n.id, n.created_at AS at FROM notifications n) AS created
       WHERE notification_deliveries.id = @id AND notification_deliveries.status = 'pending'
         -- Адресу групи змінили посеред відправки: збій стосувався попередньої.
         AND notification_deliveries.channel = @channel
         AND created.id = notification_deliveries.notification_id`,
    );
    const params = {
      channel: job.channel,
      reason: failure.reason,
      httpStatus: failure.httpStatus,
      at,
      giveUp: iso(now.getTime() - GIVE_UP_MS),
      retryAt: iso(failure.retryAt),
    };
    return this.db
      .transaction((): boolean => {
        for (const id of job.deliveryIds) {
          update.run({ ...params, id });
        }
        this.setSlot(job.channel, now.getTime(), failure.channelAt);
        return (
          this.db
            .prepare("SELECT 1 FROM notification_deliveries WHERE id = ? AND status = 'failed'")
            .get(job.deliveryIds[0]) !== undefined
        );
      })
      .immediate();
  }

  private setSlot(channel: Destination, setAt: number, nextAt: number): void {
    this.db
      .prepare(
        `INSERT INTO channel_slots (channel, set_at, next_at) VALUES (?, ?, ?)
         ON CONFLICT (channel) DO UPDATE SET set_at = excluded.set_at, next_at = excluded.next_at`,
      )
      .run(channel, iso(setAt), iso(nextAt));
  }

  // Канал прибрали з .env, і за GIVE_UP_MS він не повернувся.
  skipAbandoned(configured: Destination[], now: Date): void {
    this.db
      .prepare(
        `UPDATE notification_deliveries
         SET status = 'skipped', reason = 'channel_off', next_attempt_at = NULL, completed_at = ?
         WHERE status = 'pending' AND channel NOT IN (${configured.map(() => '?').join(', ')})
           AND EXISTS (SELECT 1 FROM notifications n WHERE n.id = notification_deliveries.notification_id AND n.created_at <= ?)`,
      )
      .run(now.toISOString(), ...configured, iso(now.getTime() - GIVE_UP_MS));
  }

  // Рядки доставки зникають разом із повідомленням; недоставлене чекає
  // свого кінця.
  deleteOlderThan(cutoffIso: string): number {
    return this.db
      .prepare(
        `DELETE FROM notifications WHERE created_at < ? AND NOT EXISTS (
           SELECT 1 FROM notification_deliveries d WHERE d.notification_id = notifications.id AND d.status = 'pending')`,
      )
      .run(cutoffIso).changes;
  }
}
