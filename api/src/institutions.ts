import { randomUUID } from 'node:crypto';
import type { Db } from './db.js';
import type { ContactView, TagView } from './monitorViews.js';
import type { OperationsRepository } from './repository.js';
import { TAG_COLOR_COUNT, type InstitutionContact, type InstitutionUpdate } from './schemas.js';

// «Північ» і «північ » — один тег. Регістр кирилиці SQLite не порівнює.
export const tagKey = (name: string): string => name.normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('uk');

// Абетку знає лише JS: у SQLite «ї» стоїть після «я».
const byName = (a: unknown, b: unknown): number => (a as TagView).name.localeCompare((b as TagView).name, 'uk');

interface TagRow extends TagView {
  institutions: number;
}

interface ContactRow {
  institution_code: string;
  contact_name: string;
  role: string | null;
  phone: string;
  hours: string | null;
  note: string | null;
  updated_at: string;
  username: string;
}

// Контакт і теги належать закладу, тобто його коду, а не серверу.
export class InstitutionStore {
  constructor(
    private readonly db: Db,
    private readonly repository: OperationsRepository,
  ) {}

  contacts(): Map<string, ContactView> {
    const rows = this.db
      .prepare('SELECT c.*, u.username FROM institution_contacts c JOIN users u ON u.id = c.updated_by')
      .all() as ContactRow[];
    return new Map(
      rows.map((row) => [
        row.institution_code,
        {
          name: row.contact_name,
          role: row.role,
          phone: row.phone,
          hours: row.hours,
          note: row.note,
          updatedAt: row.updated_at,
          updatedBy: row.username,
        },
      ]),
    );
  }

  listTags(): TagRow[] {
    return this.db
      .prepare(
        `SELECT t.id, t.name, t.color, COUNT(i.institution_code) AS institutions
         FROM tags t LEFT JOIN institution_tags i ON i.tag_id = t.id GROUP BY t.id`,
      )
      .all()
      .sort(byName) as TagRow[];
  }

  tagsByInstitution(): Map<string, TagView[]> {
    const rows = this.db
      .prepare(
        `SELECT i.institution_code, t.id, t.name, t.color FROM institution_tags i JOIN tags t ON t.id = i.tag_id`,
      )
      .all()
      .sort(byName) as (TagView & { institution_code: string })[];
    const grouped = new Map<string, TagView[]>();
    for (const { institution_code: code, ...tag } of rows) {
      grouped.set(code, [...(grouped.get(code) ?? []), tag]);
    }
    return grouped;
  }

  getTag(id: string): TagView | undefined {
    return this.db.prepare('SELECT id, name, color FROM tags WHERE id = ?').get(id) as TagView | undefined;
  }

  update(code: string, change: InstitutionUpdate, adminUserId: string, now: string): void {
    this.db.transaction(() => {
      if (change.name !== undefined) {
        const previous = this.db
          .prepare('SELECT DISTINCT institution_name AS name FROM servers WHERE institution_code = ?')
          .all(code) as { name: string | null }[];
        if (previous.some(({ name }) => name !== change.name)) {
          this.db.prepare('UPDATE servers SET institution_name = ? WHERE institution_code = ?').run(change.name, code);
          this.repository.recordAdminAction({
            action: 'institution_rename',
            institutionCode: code,
            adminUserId,
            reason: `${previous.map(({ name }) => name ?? 'без назви').join(', ')} → ${change.name}`,
            now,
          });
        }
      }
      if (change.contact === null) {
        if (this.db.prepare('DELETE FROM institution_contacts WHERE institution_code = ?').run(code).changes > 0) {
          this.repository.recordAdminAction({ action: 'contact_remove', institutionCode: code, adminUserId, now });
        }
      } else if (change.contact !== undefined) {
        this.saveContact(code, change.contact, adminUserId, now);
      }
    })();
  }

  // Ім'я й телефон у журнал дій не потрапляють.
  private saveContact(code: string, contact: InstitutionContact, adminUserId: string, now: string): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO institution_contacts (institution_code, contact_name, role, phone, hours, note, updated_at, updated_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(code, contact.name, contact.role, contact.phone, contact.hours, contact.note, now, adminUserId);
    this.repository.recordAdminAction({ action: 'contact_update', institutionCode: code, adminUserId, now });
  }

  setTags(code: string, names: string[], adminUserId: string, now: string): TagView[] {
    return this.db.transaction(() => {
      // За повтору лишається перше написання.
      const byKey = new Map([...names].reverse().map((name) => [tagKey(name), name]));
      this.db.prepare('DELETE FROM institution_tags WHERE institution_code = ?').run(code);
      for (const [key, name] of byKey) {
        let tag = this.db.prepare('SELECT id FROM tags WHERE name_key = ?').get(key) as { id: string } | undefined;
        if (!tag) {
          tag = { id: randomUUID() };
          const { total } = this.db.prepare('SELECT COUNT(*) AS total FROM tags').get() as { total: number };
          this.db
            .prepare('INSERT INTO tags (id, name, name_key, color, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?)')
            .run(tag.id, name, key, total % TAG_COLOR_COUNT, now, adminUserId);
        }
        this.db.prepare('INSERT INTO institution_tags (institution_code, tag_id) VALUES (?, ?)').run(code, tag.id);
      }
      const tags = this.tagsByInstitution().get(code) ?? [];
      const reason = tags.map(({ name }) => name).join(', ') || 'без тегів';
      this.repository.recordAdminAction({ action: 'institution_tags', institutionCode: code, adminUserId, reason, now });
      return tags;
    })();
  }

  updateTag(
    tag: TagView,
    change: { name?: string; color?: number },
    adminUserId: string,
    now: string,
  ): { tag: TagView } | { conflict: string } {
    return this.db.transaction((): { tag: TagView } | { conflict: string } => {
      const name = change.name ?? tag.name;
      const same = this.db.prepare('SELECT id FROM tags WHERE name_key = ? AND id <> ?').get(tagKey(name), tag.id) as
        | { id: string }
        | undefined;
      if (same) {
        return { conflict: same.id };
      }
      this.db
        .prepare('UPDATE tags SET name = ?, name_key = ?, color = ? WHERE id = ?')
        .run(name, tagKey(name), change.color ?? tag.color, tag.id);
      const reason = name === tag.name ? `${name}: колір` : `${tag.name} → ${name}`;
      this.repository.recordAdminAction({ action: 'tag_update', adminUserId, reason, now });
      return { tag: this.getTag(tag.id)! };
    })();
  }

  // Непорожній перелік — назви груп сповіщень, які тримають тег: він лишається,
  // бо без нього група мовчки перестала б стежити за його серверами.
  deleteTag(tag: TagView, adminUserId: string, now: string): string[] {
    return this.db.transaction((): string[] => {
      const groups = this.db
        .prepare(
          'SELECT g.name FROM alert_group_tags t JOIN alert_groups g ON g.id = t.group_id WHERE t.tag_id = ? ORDER BY g.created_at, g.rowid',
        )
        .pluck()
        .all(tag.id) as string[];
      if (groups.length > 0) {
        return groups;
      }
      // Зв'язки із закладами прибирає ON DELETE CASCADE.
      this.db.prepare('DELETE FROM tags WHERE id = ?').run(tag.id);
      this.repository.recordAdminAction({ action: 'tag_delete', adminUserId, reason: tag.name, now });
      return [];
    })();
  }

  mergeTag(tag: TagView, into: TagView, adminUserId: string, now: string): void {
    this.db.transaction(() => {
      this.db
        .prepare(
          'INSERT OR IGNORE INTO institution_tags (institution_code, tag_id) SELECT institution_code, ? FROM institution_tags WHERE tag_id = ?',
        )
        .run(into.id, tag.id);
      const groups = this.db.prepare('SELECT group_id FROM alert_group_tags WHERE tag_id = ?').pluck().all(tag.id) as string[];
      this.db
        .prepare('INSERT OR IGNORE INTO alert_group_tags (group_id, tag_id) SELECT group_id, ? FROM alert_group_tags WHERE tag_id = ?')
        .run(into.id, tag.id);
      this.db.prepare('DELETE FROM alert_group_tags WHERE tag_id = ?').run(tag.id);
      for (const groupId of groups) {
        this.repository.touchAlertGroup(groupId, adminUserId, now);
      }
      this.db.prepare('DELETE FROM tags WHERE id = ?').run(tag.id);
      this.repository.recordAdminAction({ action: 'tag_merge', adminUserId, reason: `${tag.name} → ${into.name}`, now });
    })();
  }
}
