import { Router } from 'express';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { assertWritable, type Db } from './db.js';
import type { AppConfig } from './config.js';
import type { MonitorState } from './monitorState.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

interface PackageManifest {
  version: string;
}

// Read once at module load rather than per-request; the version does not
// change while the process is running.
const packageManifest = JSON.parse(
  readFileSync(path.resolve(__dirname, '..', 'package.json'), 'utf-8'),
) as PackageManifest;

// Pure so it's testable without standing up an Express route or actually
// destroying a database file on disk — a test can hand this any Db
// (including one whose handle has already been closed) and check the
// return value directly.
// Wave-2 C5: queries the application's actual schema (the servers table)
// rather than a bare `SELECT 1`, which only proves the connection itself
// is alive and says nothing about whether the real schema this process
// depends on is present and queryable (e.g. a DB opened against the wrong
// file, or one where migrations never ran). `LIMIT 1` keeps this cheap
// and strictly read-only — no writes, no side effects — while still
// forcing SQLite to actually execute a query against the table.
export function isDbReady(db: Db): boolean {
  try {
    db.prepare('SELECT id FROM servers LIMIT 1').get();
    return true;
  } catch {
    return false;
  }
}

// Повний диск читанню не заважає, тож запис перевіряється окремо. /ready
// відкритий без входу й викликається щопівхвилини, тому не частіше ніж раз
// на хвилину; між перевірками діє попередня відповідь.
const WRITE_CHECK_INTERVAL_MS = 60_000;

function createWriteCheck(db: Db): () => boolean {
  let checkedAtMs = Number.NEGATIVE_INFINITY;
  let writable = false;
  return () => {
    if (performance.now() - checkedAtMs >= WRITE_CHECK_INTERVAL_MS) {
      try {
        assertWritable(db);
        writable = true;
      } catch (err) {
        // eslint-disable-next-line no-console
        console.error('readiness: database does not accept writes', err);
        writable = false;
      }
      checkedAtMs = performance.now();
    }
    return writable;
  };
}

// null — готовий.
export function createReadinessCheck(
  db: Db,
  config: Pick<AppConfig, 'offlineCheckIntervalMinutes'>,
  monitor: MonitorState,
): () => string | null {
  const isWritable = createWriteCheck(db);
  return () => {
    if (!isDbReady(db)) {
      return 'database unavailable';
    }
    if (!isWritable()) {
      return 'database not writable';
    }
    return monitor.isStalled(config.offlineCheckIntervalMinutes * 60_000) ? 'offline monitor stalled' : null;
  };
}

// Liveness (/health) vs readiness (/ready) split: liveness must answer
// even if the database is temporarily locked/unavailable, or a naive
// "the healthcheck failed, restart the container" reaction to a passing
// DB blip kills a process that would otherwise recover on its own.
// Readiness is what should gate "can this container actually serve
// traffic" decisions (Docker HEALTHCHECK, a future orchestrator).
export function createHealthRouter(
  db: Db,
  config: Pick<AppConfig, 'gitSha' | 'offlineCheckIntervalMinutes'>,
  monitor: MonitorState,
): Router {
  const router = Router();
  const notReadyReason = createReadinessCheck(db, config, monitor);

  // Contract required of every BSYSTEM module by the platform's Module
  // Registry (ТЗ §27): GET /health -> {status, service, version, timestamp}.
  // `revision` is additive (git SHA the running image was built from,
  // "unknown" if nothing supplied one) — not part of that contract, but
  // useful for "which build is this" debugging and doesn't break it.
  router.get('/health', (_req, res) => {
    res.status(200).json({
      status: 'ok',
      service: 'bsystem-operations-api',
      version: packageManifest.version,
      revision: config.gitSha,
      timestamp: new Date().toISOString(),
    });
  });

  router.get('/ready', (_req, res) => {
    const reason = notReadyReason();
    if (reason === null) {
      res.status(200).json({ status: 'ok', timestamp: new Date().toISOString() });
    } else {
      res.status(503).json({
        status: 'error',
        reason,
        timestamp: new Date().toISOString(),
      });
    }
  });

  return router;
}
