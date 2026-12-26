// Групи сповіщень колег: хто, про які сервери і де отримує повідомлення. У базі —
// лише chat_id або назва каналу; токени й адреси вебхуків живуть у .env.
import { randomUUID } from 'node:crypto';
import {
  DESTINATIONS,
  messengerOf,
  type AlertTargets,
  type Destination,
  type GroupDestination,
  type GroupMessenger,
  type GroupTarget,
  type StaticDestination,
} from './alertChannels.js';
import type { AppConfig } from './config.js';
import type { Db } from './db.js';
import { tagKey } from './institutions.js';
import type { OperationsRepository } from './repository.js';
import type { AlertGroupInput, AlertGroupUpdate, AlertLevel, Severity } from './schemas.js';

export const MAX_ALERT_GROUPS = 20;

export interface AlertGroup {
  id: string;
  // Той самий рядок, що channel у мітках, черзі й паузах. Нова адреса — новий
  // адресат: мітки попереднього чату їй не належать.
  destination: GroupDestination;
  name: string;
  enabled: boolean;
  messenger: GroupMessenger;
  address: string;
  level: AlertLevel;
  connection: boolean;
  // null — усі сервери.
  tagIds: string[] | null;
  updatedAt: string;
  updatedBy: string;
}

export type MessengerConfig = Pick<AppConfig, 'alertTargets'> & Partial<Pick<AppConfig, 'alertGroupWebhooks'>>;

const LEVELS: Record<AlertLevel, readonly Severity[]> = {
  errors: ['ERROR', 'CRITICAL'],
  warnings: ['WARNING', 'ERROR', 'CRITICAL'],
  all: ['SUCCESS', 'WARNING', 'ERROR', 'CRITICAL'],
};

export const wantsSeverity = (group: AlertGroup, severity: Severity): boolean => LEVELS[group.level].includes(severity);

// undefined — бота чи такого вебхука в .env немає.
export function groupTarget(
  { messenger, address }: Pick<AlertGroup, 'messenger' | 'address'>,
  config: MessengerConfig,
): GroupTarget | undefined {
  if (messenger === 'telegram') {
    const bot = config.alertTargets.telegram;
    return bot && { botToken: bot.botToken, chatId: address };
  }
  const webhook = config.alertGroupWebhooks?.find((hook) => hook.messenger === messenger && hook.name === address);
  return webhook && ('authToken' in webhook ? { authToken: webhook.authToken } : { url: webhook.url });
}

// Адреси з .env та всі налаштовані групи, зокрема вимкнені.
export function allTargets(repository: OperationsRepository, config: MessengerConfig): AlertTargets {
  const targets: AlertTargets = { ...config.alertTargets };
  for (const group of repository.listAlertGroups()) {
    const target = groupTarget(group, config);
    if (target) {
      targets[group.destination] = target;
    }
  }
  return targets;
}

export const targetNames = (targets: AlertTargets): Destination[] =>
  (Object.keys(targets) as Destination[]).filter((channel) => targets[channel] !== undefined);

// Чи стежить група за сервером цього закладу.
export function coverage(repository: OperationsRepository, group: AlertGroup): (institutionCode: string) => boolean {
  if (group.tagIds === null) {
    return () => true;
  }
  const codes = repository.alertGroupInstitutions(group.id);
  return (code) => codes.has(code);
}

function addressKey(channel: Destination, targets: AlertTargets): string | undefined {
  const target = targets[channel];
  if (target === undefined) {
    return undefined;
  }
  if ('authToken' in target) {
    return `viber ${target.authToken}`;
  }
  const address = 'chatId' in target ? target.chatId : URL.canParse(target.url) ? new URL(target.url).href : target.url;
  return `${messengerOf(channel)} ${address}`;
}

// Канал із `among`, що пише в той самий чат.
export function sameChat<T extends Destination>(
  channel: Destination,
  among: readonly T[],
  targets: AlertTargets,
): T | undefined {
  const key = addressKey(channel, targets);
  return key === undefined ? undefined : among.find((other) => addressKey(other, targets) === key);
}

// Кому з груп надсилати, крім спільних каналів `shared`: чат, спільний із
// таким каналом, отримає повідомлення від нього.
export function groupRecipients(
  groups: AlertGroup[],
  shared: readonly Destination[],
  targets: AlertTargets,
): GroupDestination[] {
  return groups
    .filter(({ enabled, destination }) => enabled && targets[destination] !== undefined && !sameChat(destination, shared, targets))
    .map(({ destination }) => destination);
}

// Канали однієї смуги не пишуть одночасно, смуги — паралельно. Бот Telegram один на
// всіх, тож усі його чати — одна смуга; група зі спільним чатом іде за його
// каналом.
export function laneOf(channel: Destination, targets: AlertTargets): Destination {
  return messengerOf(channel) === 'telegram' ? 'telegram' : (sameChat(channel, DESTINATIONS, targets) ?? channel);
}

export function intoLanes(channels: readonly Destination[], targets: AlertTargets): Map<Destination, Destination[]> {
  const lanes = new Map<Destination, Destination[]>();
  for (const channel of channels) {
    const lane = laneOf(channel, targets);
    lanes.set(lane, [...(lanes.get(lane) ?? []), channel]);
  }
  return lanes;
}

export type AlertGroupProblem = 'name_taken' | 'address_taken' | 'not_configured' | 'unknown_tag' | 'group_limit';
export type AlertGroupUpdateProblem = AlertGroupProblem | 'not_found' | 'changed';

export class AlertGroupStore {
  constructor(
    private readonly db: Db,
    private readonly repository: OperationsRepository,
    private readonly config: MessengerConfig,
  ) {}

  get(id: string): AlertGroup | undefined {
    return this.repository.listAlertGroups().find((group) => group.id === id);
  }

  create(input: AlertGroupInput, adminUserId: string, now: string): AlertGroupProblem | null {
    return this.db
      .transaction((): AlertGroupProblem | null => {
        const problem = this.conflict(input, null) ?? this.unusable(input, true);
        if (problem) {
          return problem;
        }
        if (this.repository.listAlertGroups().length >= MAX_ALERT_GROUPS) {
          return 'group_limit';
        }
        const id = randomUUID();
        this.db
          .prepare(
            `INSERT INTO alert_groups
               (id, destination, name, name_key, enabled, messenger, address, level, connection, all_servers, created_at, updated_at, updated_by)
             VALUES (@id, @destination, @name, @nameKey, @enabled, @messenger, @address, @level, @connection, @allServers, @now, @now, @adminUserId)`,
          )
          .run({ ...this.row(input), id, destination: newDestination(input.messenger), now, adminUserId });
        this.saveTags(id, input.tagIds);
        this.repository.recordAdminAction({ action: 'alert_group_create', adminUserId, reason: input.name, now });
        return null;
      })
      .immediate();
  }

  update(id: string, input: AlertGroupUpdate, adminUserId: string, now: string): AlertGroupUpdateProblem | null {
    return this.db
      .transaction((): AlertGroupUpdateProblem | null => {
        const previous = this.get(id);
        if (!previous) {
          return 'not_found';
        }
        if (input.updatedAt !== previous.updatedAt) {
          return 'changed';
        }
        const moved = input.messenger !== previous.messenger || input.address !== previous.address;
        const problem = this.conflict(input, id) ?? this.unusable(input, moved);
        if (problem) {
          return problem;
        }
        const changed = changedFields(previous, input, moved);
        if (changed.length === 0 && input.name === previous.name) {
          return null;
        }
        const destination = moved ? newDestination(input.messenger) : previous.destination;
        this.db
          .prepare(
            `UPDATE alert_groups
             SET destination = @destination, name = @name, name_key = @nameKey, enabled = @enabled, messenger = @messenger,
                 address = @address, level = @level, connection = @connection, all_servers = @allServers
             WHERE id = @id`,
          )
          .run({ ...this.row(input), id, destination });
        this.saveTags(id, input.tagIds);
        this.repository.touchAlertGroup(id, adminUserId, now);
        if (moved) {
          // Недоставлене чекало на виправлену адресу: надсилається одразу.
          this.db
            .prepare(
              `UPDATE notification_deliveries
               SET channel = ?, next_attempt_at = CASE WHEN status = 'pending' THEN NULL ELSE next_attempt_at END
               WHERE channel = ?`,
            )
            .run(destination, previous.destination);
          this.forget(previous.destination);
          this.dropRepeats(destination);
          // Новий чат не отримує того, чого група вже не стежить.
          const fits = this.fitting(this.get(id)!);
          this.skip(this.pending(destination).filter((row) => !fits(row)), now);
        }
        if (!input.enabled) {
          this.skip(this.pending(destination), now);
        }
        const name = input.name === previous.name ? input.name : `${previous.name} → ${input.name}`;
        const reason = changed.length === 0 ? name : `${name}: ${changed.join(', ')}`;
        this.repository.recordAdminAction({ action: 'alert_group_update', adminUserId, reason, now });
        return null;
      })
      .immediate();
  }

  // false — такої групи вже немає.
  delete(id: string, adminUserId: string, now: string): boolean {
    return this.db
      .transaction((): boolean => {
        const group = this.get(id);
        if (!group) {
          return false;
        }
        this.skip(this.pending(group.destination), now);
        this.forget(group.destination);
        // Теги групи прибирає ON DELETE CASCADE.
        this.db.prepare('DELETE FROM alert_groups WHERE id = ?').run(id);
        this.repository.recordAdminAction({ action: 'alert_group_delete', adminUserId, reason: group.name, now });
        return true;
      })
      .immediate();
  }

  // Група з чатом спільного каналу не отримала того, що мав надіслати він:
  // коли його вимикають, вона забирає його чергу.
  setSharedEnabled(channel: StaticDestination, enabled: boolean, adminUserId: string, now: string): void {
    this.db
      .transaction(() => {
        this.repository.setAlertChannelEnabled(channel, enabled, adminUserId, now);
        if (!enabled) {
          this.takeOver(channel);
        }
      })
      .immediate();
  }

  private takeOver(channel: StaticDestination): void {
    const targets = allTargets(this.repository, this.config);
    const heir = this.repository
      .listAlertGroups()
      .find(({ enabled, destination }) => enabled && sameChat(destination, [channel], targets));
    if (!heir) {
      return;
    }
    const move = this.db.prepare('UPDATE OR IGNORE notification_deliveries SET channel = ? WHERE id = ?');
    for (const { id } of this.pending(channel).filter(this.fitting(heir))) {
      move.run(heir.destination, id);
    }
    // Чат той самий: пауза, яку він просив, і відправка, що саме йде, діють
    // далі, інакше розпочате повідомлення пішло б двічі.
    this.db
      .prepare(
        `INSERT INTO channel_slots (channel, set_at, next_at) SELECT ?, set_at, next_at FROM channel_slots WHERE channel = ?
         ON CONFLICT (channel) DO UPDATE SET set_at = excluded.set_at, next_at = excluded.next_at
         WHERE excluded.next_at > channel_slots.next_at`,
      )
      .run(heir.destination, channel);
  }

  private row(input: AlertGroupInput) {
    return {
      name: input.name,
      nameKey: tagKey(input.name),
      enabled: input.enabled ? 1 : 0,
      messenger: input.messenger,
      address: input.address,
      level: input.level,
      connection: input.connection ? 1 : 0,
      allServers: input.tagIds === null ? 1 : 0,
    };
  }

  private conflict(input: AlertGroupInput, ownId: string | null): AlertGroupProblem | null {
    const others = this.repository.listAlertGroups().filter(({ id }) => id !== ownId);
    if (others.some(({ name }) => tagKey(name) === tagKey(input.name))) {
      return 'name_taken';
    }
    return others.some(({ messenger, address }) => messenger === input.messenger && address === input.address)
      ? 'address_taken'
      : null;
  }

  // Адреса, що зникла з .env, решти змін не забороняє: зламану групу можна
  // принаймні вимкнути.
  private unusable(input: AlertGroupInput, newAddress: boolean): AlertGroupProblem | null {
    if (newAddress && groupTarget(input, this.config) === undefined) {
      return 'not_configured';
    }
    const tag = this.db.prepare('SELECT 1 FROM tags WHERE id = ?');
    return (input.tagIds ?? []).every((id) => tag.get(id) !== undefined) ? null : 'unknown_tag';
  }

  private saveTags(id: string, tagIds: string[] | null): void {
    this.db.prepare('DELETE FROM alert_group_tags WHERE group_id = ?').run(id);
    const insert = this.db.prepare('INSERT INTO alert_group_tags (group_id, tag_id) VALUES (?, ?)');
    for (const tagId of tagIds ?? []) {
      insert.run(id, tagId);
    }
  }

  private pending(channel: Destination): PendingRow[] {
    return this.db
      .prepare(
        `SELECT d.id, n.severity, s.institution_code AS institutionCode
         FROM notification_deliveries d
         JOIN notifications n ON n.id = d.notification_id JOIN servers s ON s.id = d.server_id
         WHERE d.channel = ? AND d.status = 'pending' ORDER BY d.id`,
      )
      .all(channel) as PendingRow[];
  }

  private fitting(group: AlertGroup): (row: PendingRow) => boolean {
    const covers = coverage(this.repository, group);
    return ({ severity, institutionCode }) => wantsSeverity(group, severity) && covers(institutionCode);
  }

  private skip(rows: PendingRow[], now: string): void {
    const update = this.db.prepare(
      `UPDATE notification_deliveries
       SET status = 'skipped', reason = 'channel_off', next_attempt_at = NULL, completed_at = ? WHERE id = ?`,
    );
    for (const { id } of rows) {
      update.run(now, id);
    }
  }

  // Новий чат може бути чатом спільного каналу, який те саме вже надіслав або
  // саме надсилає.
  private dropRepeats(destination: GroupDestination): void {
    const targets = allTargets(this.repository, this.config);
    for (const shared of DESTINATIONS) {
      if (this.repository.isAlertChannelEnabled(shared) && sameChat(destination, [shared], targets)) {
        this.db
          .prepare(
            `DELETE FROM notification_deliveries WHERE channel = ? AND status = 'pending' AND notification_id IN (
               SELECT notification_id FROM notification_deliveries WHERE channel = ? AND status IN ('pending', 'delivered'))`,
          )
          .run(destination, shared);
      }
    }
  }

  private forget(destination: GroupDestination): void {
    this.repository.clearOfflineAlerts(destination);
    this.db.prepare('DELETE FROM channel_slots WHERE channel = ?').run(destination);
  }
}

interface PendingRow {
  id: number;
  severity: Severity;
  institutionCode: string;
}

const newDestination = (messenger: GroupMessenger): GroupDestination => `${messenger}:${randomUUID()}`;

// Для журналу дій: що змінено, без самих значень — адреса туди не потрапляє.
function changedFields(previous: AlertGroup, input: AlertGroupInput, moved: boolean): string[] {
  const tags = (ids: string[] | null): string => (ids === null ? 'усі' : [...ids].sort().join());
  const fields: Array<[boolean, string]> = [
    [input.enabled !== previous.enabled, input.enabled ? 'увімкнено' : 'вимкнено'],
    [moved, 'адреса'],
    [input.level !== previous.level, 'рівень'],
    [input.connection !== previous.connection, "зв'язок"],
    [tags(input.tagIds) !== tags(previous.tagIds), 'сервери'],
  ];
  return fields.filter(([changed]) => changed).map(([, word]) => word);
}
