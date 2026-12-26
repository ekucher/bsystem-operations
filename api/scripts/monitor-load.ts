// Навантаження монітора 1.1: 150 серверів, 200 тис. подій за 90 днів і 400
// ночей добової історії. База тимчасова, у робочу нічого не пише.
//   npx tsx scripts/monitor-load.ts [серверів] [подій]
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db.js';
import { hashSecret } from '../src/crypto.js';
import { OperationsRepository } from '../src/repository.js';
import type { Severity } from '../src/schemas.js';

const SERVERS = Number(process.argv[2] ?? 150);
const EVENTS = Number(process.argv[3] ?? 200_000);
const LIMIT_MS = 300;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const dir = mkdtempSync(path.join(tmpdir(), 'monitor-load-'));
const db = openDb(path.join(dir, 'load.sqlite3'));
db.pragma('synchronous = OFF');
const repository = new OperationsRepository(db);
const config = loadConfig({ OPERATIONS_DB_PATH: path.join(dir, 'load.sqlite3'), OPERATIONS_BOOTSTRAP_SECRET: 'x'.repeat(32) } as NodeJS.ProcessEnv);
const now = Date.now();
const iso = (ms: number): string => new Date(ms).toISOString();
const local = (ms: number): string => iso(ms + 2 * HOUR).replace(/[-:]/g, '').replace('T', '_').slice(0, 15);
const stages = (names: string[], bad: boolean) =>
  names.map((name, i) => ({ name, status: bad && i === names.length - 1 ? 'ERROR' : 'OK', details: bad ? 'немає з’єднання з приймальним сервером, спроб: 3' : null, durationMs: 1000 + i }));
const BACKUP = ['Перевірка середовища', 'Перевірка вільного місця', 'Перевірка складу джерел', 'Архівація MODEL', 'Архівація BLOG', 'Архівація BRAVOEXCH', 'Перевірка резервних копій', 'Локальна синхронізація BAZA_APP', 'Локальна синхронізація BAZA_WWW', 'Копіювання архівів на NAS/SMB', 'Очищення старих backup generation', 'Очищення старих журналів', 'SFTP: резервні копії'];
const HEALTH = ['Середовище й цілісність інструментів', 'Керовані служби', 'Локальні резервні копії', 'BAZA_APP (локальна копія)', 'BAZA_WWW (локальна копія)', 'Відновлюваність (restore drill)', 'NAS/SMB', 'Сповіщення', 'SFTP: резервні копії'];
const MAINTENANCE = ['Перевірка вільного місця', 'Зупинка служб', 'Перевірка розмірів .md', 'Обробка trace і логів', 'Відновлення стану служб', 'Контроль діапазонів ID', 'Реставрація моделі'];
const services = ['BRAVO', 'exchangAPI', 'BravoWeb', 'BRAVO_Lic', 'postgresql'].map((name) => ({ name, status: 'running' as const, startMode: 'Automatic' as const }));

const started = performance.now();
const ids = Array.from({ length: SERVERS }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
db.exec(`INSERT INTO users (id, username, password_hash, role, created_at) VALUES ('u', 'load', 'x', 'admin', '${iso(now)}')`);
repository.createSession({ tokenHash: hashSecret('load-token'), userId: 'u', now: iso(now), expiresAt: iso(now + DAY) });
const days = 90;
const perDay = Math.max(1, Math.round(EVENTS / SERVERS / days));
let total = 0;
db.transaction(() => {
  ids.forEach((id, s) => {
    db.prepare("INSERT INTO servers (id, institution_code, product_type, hostname, status, created_at, approved_at) VALUES (?, ?, 'LIMS', ?, 'approved', ?, ?)")
      .run(id, String(90_000_000 + s), `LOAD-${s}`, iso(now - 420 * DAY), iso(now - 420 * DAY));
    const history = db.prepare("INSERT INTO backup_nights (server_id, night, outcome, local_ok_at, sftp, smb, finished_at, enabled_count, published_count, attempts, updated_at) VALUES (?, ?, 'ok', ?, 'ok', 'ok', ?, 3, 3, 1, ?)");
    const streams = db.prepare("INSERT INTO stream_nights (server_id, night, stream, outcome, at) VALUES (?, ?, ?, 'ok', ?)");
    for (let d = 399; d > days; d -= 1) {
      const at = iso(now - d * DAY);
      history.run(id, at.slice(0, 10), at, at, at);
      streams.run(id, at.slice(0, 10), 'maintenance', at);
      streams.run(id, at.slice(0, 10), 'health', at);
    }
    for (let d = days - 1; d >= 0; d -= 1) {
      const midnight = Math.floor(now / DAY) * DAY - d * DAY;
      for (let n = 0; n < perDay; n += 1) {
        const at = midnight - 3 * HOUR + n * (22 / perDay) * HOUR + s * 1000;
        if (at + HOUR > now) {
          continue;
        }
        const bad = (s * 31 + d * 7 + n) % 23 === 0;
        const kind = n === 0 ? 'backup' : n === 1 ? 'maintenance' : n % 2 === 0 ? 'health' : 'baza';
        const names = kind === 'backup' ? BACKUP : kind === 'maintenance' ? MAINTENANCE : HEALTH;
        // Справжня перевірка стану без проблем має записи в журналі: WARNING, код 10.
        const quiet = kind === 'health' && !bad;
        const severity: Severity = bad ? 'ERROR' : quiet ? 'WARNING' : 'SUCCESS';
        const steps = stages(names, bad);
        // Ремонт бази — раз на тиждень, а в кожного десятого сервера — ніколи.
        if (kind === 'maintenance' && (s % 10 === 0 || (d + s) % 7 !== 0)) {
          Object.assign(steps[steps.length - 1], { status: 'SKIPPED', details: 'не заплановано на цей запуск' });
        }
        const details =
          kind === 'baza'
            ? { syncBaza: true, components: { BAZA_APP: { status: 'OK', success: !bad, error: '' } }, exitCode: 0, durationMs: 60_000 }
            : { ...(kind === 'backup' ? { generationId: local(at), status: 'COMPLETE', publishedComponentCount: 3, enabledComponentCount: 3 } : {}), exitCode: bad ? 50 : quiet ? 10 : 0, ...(quiet ? { warnCount: 0, errorCount: 0, logWarningCount: 3, toolIntegrityShouldBlock: false } : {}), durationMs: 1_800_000, stages: steps };
        const end = iso(at + HOUR / 2);
        repository.insertEvent({
          serverId: id, category: kind === 'baza' ? 'backup' : kind, severity, now: end, occurredAt: end, eventId: `${s}-${d}-${n}`,
          payload: { message: `Подія навантаження ${s}/${d}/${n}: завершено`, component: kind === 'health' ? 'Health' : 'Archive', services: kind === 'health' ? services : undefined, details },
        });
        total += 1;
      }
    }
    repository.touchLastSeen(id, iso(now), { bravoVersion: '5.3.0' });
  });
})();
db.pragma('wal_checkpoint(TRUNCATE)');
const size = statSync(path.join(dir, 'load.sqlite3')).size / 1024 / 1024;
console.log(`серверів ${SERVERS}, подій ${total}, база ${size.toFixed(0)} МБ, заповнення ${((performance.now() - started) / 1000).toFixed(0)} с`);

const server = createApp(repository, config, db).listen(0, '127.0.0.1', async () => {
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  let failed = false;
  try {
    const card = `/admin/servers/${ids[0]}`;
    for (const url of ['/admin/servers', '/admin/fleet/status', '/admin/fleet/nights', '/admin/fleet/nights?days=30', '/admin/fleet/nights?days=90', '/admin/fleet/nights?days=400', '/admin/events?result=bad', '/admin/events?result=bad&kind=health&days=30&limit=200', '/admin/events?result=bad&days=30&q=LOAD-14&limit=200', '/admin/events?result=bad&kind=other', '/admin/events?q=LOAD-7', card, `${card}/nights?days=400`, `${card}/services?days=90`, `${card}/runs?days=90`, `${card}/events`, `${card}/history`, `${card}/recovery`]) {
      const times: number[] = [];
      let bytes = 0;
      for (let i = 0; i < 12; i += 1) {
        const from = performance.now();
        const res = await fetch(base + url, { headers: { cookie: 'ops_session=load-token' } });
        bytes = (await res.arrayBuffer()).byteLength;
        times.push(performance.now() - from);
        if (res.status !== 200) {
          throw new Error(`${url}: HTTP ${res.status}`);
        }
      }
      const [first, ...rest] = times;
      const sorted = rest.sort((a, b) => a - b);
      const worst = sorted[sorted.length - 1]; // перший запит після запуску — окремо
      failed ||= worst > LIMIT_MS;
      console.log(`${worst > LIMIT_MS ? 'ПОВІЛЬНО' : 'ок      '} медіана ${sorted[5].toFixed(0).padStart(4)} мс, найдовше ${worst.toFixed(0).padStart(4)}, перше ${first.toFixed(0).padStart(4)}, ${(bytes / 1024).toFixed(0).padStart(5)} КБ  ${url.replace(ids[0], ':id')}`);
    }
  } finally {
    server.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
  process.exitCode = failed ? 1 : 0;
});
