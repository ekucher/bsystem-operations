import type { Db } from './db.js';
import { addDays, nightOf } from './kyivTime.js';
import type { HistoryEntry, HistoryView } from './monitorViews.js';
import type { BackupNightRow } from './nightStore.js';
import { isCompleteCopy, isFailedCopy } from './nightSummary.js';
import type { OperationsRepository } from './repository.js';
import type { AcknowledgementRequest, AdminActionType } from './schemas.js';

export interface AcknowledgementRecord {
  kind: 'work' | 'planned';
  by: string;
  at: string;
  until: string;
  note: string | null;
  problemKeys: string[];
  openKeys: string[];
  closedAt: string | null;
}

interface Episode {
  from: string;
  to: string;
  nights: number;
  reason: string | null;
  startedAt: string;
  // null — триває.
  ended: { at: string; localOnly: boolean } | null;
}

const ACTION_TEXT: Record<Exclude<AdminActionType, 'note_add'>, string> = {
  approve: 'Підтверджено підключення',
  revoke: 'Відкликано',
  reissue: 'Перевидано ключ',
  acknowledge: 'Взято в роботу',
  planned_work: 'Записано планові роботи',
  acknowledge_remove: 'Знято позначку',
  parts_accept: 'Менший склад копії визнано нормою',
  institution_rename: 'Змінено назву закладу',
  contact_update: 'Змінено контакт',
  contact_remove: 'Прибрано контакт',
  institution_tags: 'Змінено теги',
  tag_update: 'Змінено тег',
  tag_merge: "Об'єднано теги",
  tag_delete: 'Видалено тег',
  alert_group_create: 'Створено групу сповіщень',
  alert_group_update: 'Змінено групу сповіщень',
  alert_group_delete: 'Видалено групу сповіщень',
};

// Ночі без копії поспіль — одна справа. Ніч без даних чи з пропущеним
// прогоном її не закінчує: копії як не було, так і немає.
function episodes(nights: BackupNightRow[]): Episode[] {
  const found: Episode[] = [];
  let open: Episode | null = null;
  for (const row of nights) {
    if (isFailedCopy(row.outcome)) {
      if (open === null) {
        open = { from: row.night, to: row.night, nights: 0, reason: null, startedAt: row.finished_at, ended: null };
        found.push(open);
      }
      open.to = row.night;
      open.nights += 1;
      open.reason = row.reason;
    } else if (open !== null && isCompleteCopy(row.outcome)) {
      open.ended = { at: row.local_ok_at ?? row.finished_at, localOnly: row.outcome === 'local_only' };
      open = null;
    }
  }
  return found;
}

export class CaseStore {
  constructor(
    private readonly db: Db,
    private readonly repository: OperationsRepository,
  ) {}

  acknowledgements(serverId: string | null = null): Map<string, AcknowledgementRecord> {
    const rows = this.db
      .prepare('SELECT a.*, u.username FROM acknowledgements a JOIN users u ON u.id = a.created_by WHERE ? IS NULL OR a.server_id = ?')
      .all(serverId, serverId) as {
      server_id: string;
      kind: 'work' | 'planned';
      problem_keys: string;
      open_keys: string;
      closed_at: string | null;
      note: string | null;
      until: string;
      created_at: string;
      username: string;
    }[];
    return new Map(
      rows.map((row) => [
        row.server_id,
        {
          kind: row.kind,
          by: row.username,
          at: row.created_at,
          until: row.until,
          note: row.note,
          problemKeys: JSON.parse(row.problem_keys) as string[],
          openKeys: JSON.parse(row.open_keys) as string[],
          closedAt: row.closed_at,
        },
      ]),
    );
  }

  acknowledge(serverId: string, input: AcknowledgementRequest, adminUserId: string, now: string): void {
    const keys = JSON.stringify([...new Set(input.problemKeys)]);
    this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT OR REPLACE INTO acknowledgements (server_id, kind, problem_keys, open_keys, note, until, created_at, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(serverId, input.kind, keys, keys, input.note, input.until, now, adminUserId);
      const action = input.kind === 'planned' ? 'planned_work' : 'acknowledge';
      this.repository.recordAdminAction({ action, serverId, adminUserId, reason: input.note ?? undefined, now });
    })();
  }

  hasOpenAcknowledgement(serverId: string, now: string): boolean {
    return (
      this.db
        .prepare('SELECT 1 FROM acknowledgements WHERE server_id = ? AND closed_at IS NULL AND until > ?')
        .get(serverId, now) !== undefined
    );
  }

  // Проблема, що зникла, вибуває назавжди; без жодної взята в роботу справа
  // закривається. Планові роботи тривають до свого строку.
  closeResolved(serverId: string, critical: string[], now: string): void {
    const ack = this.acknowledgements(serverId).get(serverId);
    if (!ack || ack.closedAt !== null) {
      return;
    }
    const open = ack.openKeys.filter((key) => critical.includes(key));
    const closedAt = ack.kind === 'work' && open.length === 0 ? now : null;
    if (open.length < ack.openKeys.length || closedAt !== null) {
      this.db
        .prepare('UPDATE acknowledgements SET open_keys = ?, closed_at = ? WHERE server_id = ?')
        .run(JSON.stringify(open), closedAt, serverId);
    }
  }

  removeAcknowledgement(serverId: string, adminUserId: string, now: string): void {
    this.db.transaction(() => {
      if (this.db.prepare('DELETE FROM acknowledgements WHERE server_id = ?').run(serverId).changes > 0) {
        this.repository.recordAdminAction({ action: 'acknowledge_remove', serverId, adminUserId, now });
      }
    })();
  }

  acceptParts(serverId: string, night: string, enabled: number | null, adminUserId: string, now: string): void {
    this.db.transaction(() => {
      this.db.prepare('UPDATE servers SET parts_baseline_from = ? WHERE id = ?').run(night, serverId);
      const reason = enabled === null ? undefined : `частин: ${enabled}`;
      this.repository.recordAdminAction({ action: 'parts_accept', serverId, adminUserId, reason, now });
    })();
  }

  addNote(serverId: string, text: string, user: { id: string; username: string }, now: string): HistoryEntry {
    this.db.transaction(() => {
      this.db
        .prepare('INSERT INTO case_notes (server_id, text, created_at, created_by) VALUES (?, ?, ?, ?)')
        .run(serverId, text, now, user.id);
      this.repository.recordAdminAction({ action: 'note_add', serverId, adminUserId: user.id, now });
    })();
    return { at: now, kind: 'note', by: user.username, text };
  }

  history(serverId: string, institutionCode: string, nights: BackupNightRow[]): HistoryView {
    const notes = this.db
      .prepare(
        `SELECT n.text, n.created_at AS at, u.username AS by FROM case_notes n JOIN users u ON u.id = n.created_by
         WHERE n.server_id = ? ORDER BY n.created_at DESC, n.id DESC LIMIT 200`,
      )
      .all(serverId) as { text: string; at: string; by: string }[];
    const actions = this.db
      .prepare(
        `SELECT a.action, a.reason, a.created_at AS at, u.username AS by FROM admin_actions a JOIN users u ON u.id = a.admin_user_id
         WHERE (a.server_id = ? OR (a.server_id IS NULL AND a.institution_code = ?)) AND a.action <> 'note_add'
         ORDER BY a.created_at DESC, a.id DESC LIMIT 100`,
      )
      .all(serverId, institutionCode) as { action: string; reason: string | null; at: string; by: string }[];
    const found = episodes(nights);
    const entries: HistoryEntry[] = [
      ...notes.map((note): HistoryEntry => ({ ...note, kind: 'note' })),
      ...actions.map(({ action, reason, at, by }): HistoryEntry => {
        const name = ACTION_TEXT[action as keyof typeof ACTION_TEXT] ?? action;
        return { at, by, kind: 'action', text: reason ? `${name}: ${reason}` : name };
      }),
      ...found.slice(-10).flatMap(({ startedAt, reason, ended }): HistoryEntry[] => [
        { at: startedAt, by: null, kind: 'problem_started', text: `Почалося: ${reason ?? 'копію не створено'}` },
        ...(ended
          ? [{ at: ended.at, by: null, kind: 'problem_ended' as const, text: ended.localOnly ? 'Копія на сервері знову є' : 'Копія знову повна' }]
          : []),
      ]),
    ].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));

    const current = found.at(-1);
    const past =
      current && current.ended === null && current.reason !== null
        ? found.filter((episode) => episode !== current && episode.reason === current.reason).at(-1)
        : undefined;
    // Те, що записали під час тієї справи або одразу після неї.
    const until = past && addDays(past.to, 4);
    const note = past && notes.find(({ at }) => at >= past.startedAt && nightOf(Date.parse(at)) <= until!);
    return {
      entries,
      pastCase: past ? { from: past.from, to: past.to, nights: past.nights, reason: past.reason, note: note?.text ?? null } : null,
    };
  }
}
