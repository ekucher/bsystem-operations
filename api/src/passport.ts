// Паспорт сервера: відомості про машину, на якій встановлено BRAVO. Зберігається
// лише останній; віддається тільки в картці сервера, бо містить внутрішні адреси.
import { z } from 'zod';
import type { Db } from './db.js';
import { cleanLine } from './notificationText.js';
import { windowsSupportEnd } from './windowsSupport.js';

// Хибне поле відкидається, решта паспорта лишається.
const optional = <T extends z.ZodType>(schema: T) => schema.optional().catch(undefined);
const text = (max: number) => optional(z.string().max(1000).transform((value) => cleanLine(value).slice(0, max)).refine((value) => value !== ''));
const count = optional(z.number().int().min(0).max(Number.MAX_SAFE_INTEGER));
const flag = optional(z.boolean());
const at = optional(z.string().max(40).refine((value) => !Number.isNaN(Date.parse(value))).transform((value) => new Date(value).toISOString()));
// Зайві записи й записи без обов'язкового поля відкидаються поодинці.
const list = <T extends z.ZodType>(schema: T, max: number) =>
  optional(
    z.array(z.unknown()).transform((items) =>
      items.slice(0, max * 4).flatMap((item) => {
        const parsed = schema.safeParse(item);
        return parsed.success ? [parsed.data as z.infer<T>] : [];
      }).slice(0, max),
    ),
  );

const PRIVATE_IPV4 = /^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/;

const Volume = z
  .object({
    name: z.string().regex(/^[A-Za-z]:$/).transform((name) => name.toUpperCase()),
    fileSystem: text(20),
    totalBytes: z.number().int().positive(),
    freeBytes: z.number().int().min(0),
    roles: list(z.enum(['system', 'data', 'copies']), 3),
  })
  .refine(({ totalBytes, freeBytes }) => freeBytes <= totalBytes);

const Disk = z.object({
  model: text(100),
  mediaType: optional(z.enum(['SSD', 'HDD'])),
  sizeBytes: count,
  health: optional(z.enum(['healthy', 'warning', 'unhealthy'])),
  predictFailure: flag,
});

export const PassportRequest = z.object({
  schemaVersion: z.number().int().min(1),
  occurredAt: at,
  os: optional(
    z.object({
      name: text(100), version: text(40), build: text(20), displayVersion: text(20), edition: text(40),
      server: flag, architecture: text(20), installedAt: at,
    }),
  ),
  lastBootAt: at,
  utcOffsetMinutes: optional(z.number().int().min(-840).max(840)),
  powershell: text(40),
  domainJoined: flag,
  hardware: optional(
    z.object({
      manufacturer: text(100), model: text(100), virtual: flag,
      cpu: optional(z.object({ name: text(100), sockets: count, cores: count, threads: count })),
      memoryTotalBytes: count, memoryFreeBytes: count,
    }),
  ),
  volumes: list(Volume, 26),
  disks: list(Disk, 32),
  smartPredictFailure: flag,
  updates: optional(z.object({ lastInstalledAt: at, pendingReboot: flag })),
  events30d: optional(z.object({ unexpectedShutdowns: count, blueScreens: count, diskErrors: count })),
  ipv4: list(z.ipv4().regex(PRIVATE_IPV4), 16),
});
export type Passport = Omit<z.infer<typeof PassportRequest>, 'schemaVersion' | 'occurredAt'>;

export interface PassportView extends Passport {
  receivedAt: string;
  // YYYY-MM-DD; null — збірка чи редакція невідома.
  windowsSupportEnd: string | null;
}

export class PassportStore {
  constructor(private readonly db: Db) {}

  save(serverId: string, { schemaVersion: _schema, occurredAt: _occurred, ...passport }: z.infer<typeof PassportRequest>, now: string): void {
    this.db
      .prepare(
        `INSERT INTO server_passports (server_id, received_at, data) VALUES (?, ?, ?)
         ON CONFLICT (server_id) DO UPDATE SET received_at = excluded.received_at, data = excluded.data`,
      )
      .run(serverId, now, JSON.stringify(passport));
  }

  get(serverId: string): PassportView | null {
    const row = this.db.prepare('SELECT received_at, data FROM server_passports WHERE server_id = ?').get(serverId) as
      | { received_at: string; data: string }
      | undefined;
    if (!row) {
      return null;
    }
    const passport = JSON.parse(row.data) as Passport;
    return { ...passport, receivedAt: row.received_at, windowsSupportEnd: windowsSupportEnd(passport.os ?? {}) };
  }
}
