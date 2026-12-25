import { randomBytes, randomUUID } from 'node:crypto';
import { generateApiKey, hashesMatch, hashSecret } from './crypto.js';
import type { Db } from './db.js';
import type { OperationsRepository, ServerRow } from './repository.js';
import type { ProductType } from './schemas.js';

export const CODE_TTL_MS = 7 * 24 * 60 * 60_000;
const CODE_FORMAT = /^[0-9a-f]{32}$/;

interface CodeRow {
  id: string;
  institution_name: string;
  institution_code: string;
  product_type: ProductType;
  server_id: string | null;
  created_at: string;
  created_by: string;
  created_by_name: string;
  expires_at: string;
  revoked_at: string | null;
  used_at: string | null;
  used_server_id: string | null;
  used_claim_hash: string | null;
}

export interface EnrollmentCodeView {
  id: string;
  status: 'active' | 'used' | 'expired' | 'revoked';
  institutionName: string;
  institutionCode: string;
  productType: ProductType;
  serverId: string | null;
  usedServerId: string | null;
  usedAt: string | null;
  createdAt: string;
  createdBy: string;
  expiresAt: string;
}

export type RegisterResult =
  | { ok: true; apiKey: string; server: ServerRow }
  // reason і codeId — лише для журналу: назовні всі відмови однакові.
  | { ok: false; reason: string; codeId: string | null };

function toView(row: CodeRow, now: string): EnrollmentCodeView {
  return {
    id: row.id,
    status: row.used_at ? 'used' : row.revoked_at ? 'revoked' : row.expires_at <= now ? 'expired' : 'active',
    institutionName: row.institution_name,
    institutionCode: row.institution_code,
    productType: row.product_type,
    serverId: row.server_id,
    usedServerId: row.used_server_id,
    usedAt: row.used_at,
    createdAt: row.created_at,
    createdBy: row.created_by_name,
    expiresAt: row.expires_at,
  };
}

const SELECT = 'SELECT c.*, u.username AS created_by_name FROM enrollment_codes c JOIN users u ON u.id = c.created_by';

// Одноразові коди підключення. Сам код існує лише у відповіді адміністратору;
// у базі — хеш (128 випадкових біт не потребують солі).
export class EnrollmentCodeStore {
  constructor(
    private readonly db: Db,
    private readonly repository: OperationsRepository,
  ) {}

  // serverId — заміна ключа цього сервера; попередні його коди скасовуються.
  issue(input: {
    institutionName: string;
    institutionCode: string;
    productType: ProductType;
    serverId: string | null;
    adminUserId: string;
    now: Date;
  }): { code: string; view: EnrollmentCodeView } {
    const code = randomBytes(16).toString('hex');
    const id = randomUUID();
    const now = input.now.toISOString();
    this.db
      .transaction(() => {
        if (input.serverId !== null) {
          this.repository.voidEnrollmentCodes(input.serverId, now);
        }
        this.db
          .prepare(
            `INSERT INTO enrollment_codes
               (id, code_hash, institution_name, institution_code, product_type, server_id, created_at, created_by, expires_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            id,
            hashSecret(code),
            input.institutionName,
            input.institutionCode,
            input.productType,
            input.serverId,
            now,
            input.adminUserId,
            new Date(input.now.getTime() + CODE_TTL_MS).toISOString(),
          );
      })
      .immediate();
    return { code, view: this.get(id, now)! };
  }

  get(id: string, now: string): EnrollmentCodeView | undefined {
    const row = this.db.prepare(`${SELECT} WHERE c.id = ?`).get(id) as CodeRow | undefined;
    return row && toView(row, now);
  }

  list(now: string): EnrollmentCodeView[] {
    const rows = this.db.prepare(`${SELECT} ORDER BY c.created_at DESC, c.rowid DESC LIMIT 200`).all() as CodeRow[];
    return rows.map((row) => toView(row, now));
  }

  revoke(id: string, now: string): boolean {
    return (
      this.db
        .prepare(
          `UPDATE enrollment_codes SET revoked_at = ?
           WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?`,
        )
        .run(now, id, now).changes > 0
    );
  }

  // Перевірка коду, запис сервера й новий ключ — одна транзакція IMMEDIATE:
  // з одночасних запитів код дістанеться рівно одній парі serverId + claim.
  // Та сама пара може повторити запит, доки ключ не використано (втрачена
  // відповідь): тоді чинним лишається тільки останній виданий ключ.
  register(input: { code: string; serverId: string; claim: string; hostname: string; bravoVersion?: string; now: string }): RegisterResult {
    return this.db.transaction((): RegisterResult => this.registerLocked(input)).immediate();
  }

  private registerLocked(input: Parameters<EnrollmentCodeStore['register']>[0]): RegisterResult {
    const { now } = input;
    const row = CODE_FORMAT.test(input.code)
      ? (this.db.prepare(`${SELECT} WHERE c.code_hash = ?`).get(hashSecret(input.code)) as CodeRow | undefined)
      : undefined;
    const reject = (reason: string): RegisterResult => ({ ok: false, reason, codeId: row?.id ?? null });
    if (!row) {
      return reject('unknown code');
    }
    if (row.revoked_at !== null) {
      return reject('revoked');
    }
    if (row.expires_at <= now) {
      return reject('expired');
    }
    const claimHash = hashSecret(input.claim);
    // Той самий GUID іншим регістром — той самий сервер.
    const known = this.db.prepare('SELECT id FROM servers WHERE lower(id) = lower(?)').get(input.serverId) as
      | { id: string }
      | undefined;
    const serverId = known?.id ?? input.serverId.toLowerCase();
    const server = this.repository.getServer(serverId);
    if (row.used_at !== null) {
      if (row.used_server_id !== serverId || !hashesMatch(row.used_claim_hash, claimHash)) {
        return reject('already used by another server');
      }
      if (server?.status !== 'approved' || server.key_issue_until === null) {
        return reject('already used, key applied');
      }
    } else if (row.server_id === null ? server !== undefined : row.server_id !== serverId) {
      // Інакше код одного закладу дав би забрати сервер іншого.
      return reject(row.server_id === null ? 'server id already registered' : 'issued for another server');
    }

    const apiKey = generateApiKey();
    this.db
      .prepare(
        `INSERT INTO servers
           (id, institution_code, institution_name, product_type, hostname, status, created_at, approved_at,
            enrollment_claim_hash, api_key_hash, key_issue_until, registered_by_code)
         VALUES (@id, @institutionCode, @institutionName, @productType, @hostname, 'approved', @now, @now,
                 @claimHash, @keyHash, @keyIssueUntil, 1)
         ON CONFLICT (id) DO UPDATE SET
           institution_code = excluded.institution_code, institution_name = excluded.institution_name,
           product_type = excluded.product_type, hostname = excluded.hostname, status = 'approved',
           approved_at = COALESCE(approved_at, excluded.approved_at),
           enrollment_claim_hash = excluded.enrollment_claim_hash, api_key_hash = excluded.api_key_hash,
           key_issue_until = excluded.key_issue_until, registered_by_code = 1`,
      )
      .run({
        id: serverId,
        institutionCode: row.institution_code,
        institutionName: row.institution_name,
        productType: row.product_type,
        hostname: input.hostname,
        now,
        claimHash,
        keyHash: hashSecret(apiKey),
        // Доки ключ не використано, код можна повторити (closeKeyIssuance).
        keyIssueUntil: row.expires_at,
      });
    this.repository.touchLastSeen(serverId, now, { bravoVersion: input.bravoVersion });
    if (row.used_at === null) {
      this.db
        .prepare('UPDATE enrollment_codes SET used_at = ?, used_server_id = ?, used_claim_hash = ? WHERE id = ?')
        .run(now, serverId, claimHash, row.id);
      this.repository.recordAdminAction({
        action: server ? 'reissue' : 'approve',
        serverId,
        adminUserId: row.created_by,
        reason: 'Код підключення',
        now,
      });
    }
    return { ok: true, apiKey, server: this.repository.getServer(serverId)! };
  }
}
