import { createApp } from './app.js';
import { scheduleSessionCleanup } from './auth.js';
import { ConfigError, loadConfig, type AppConfig } from './config.js';
import { openDb } from './db.js';
import { scheduleDiskSpaceCheck } from './diskSpace.js';
import { MonitorState } from './monitorState.js';
import { createIngestApp } from './ingestApp.js';
import { NotificationStore } from './notificationStore.js';
import { NotificationWorker } from './notificationWorker.js';
import { OperationsRepository } from './repository.js';
import { scheduleOfflineMonitor } from './offlineMonitor.js';
import { NightStore, NightWriter } from './nightStore.js';
import { scheduleNightCleanup, scheduleNotificationCleanup, scheduleRetentionCleanup } from './retention.js';

// Fail fast with a readable message (not a stack trace, not a silent
// NaN/undefined creeping into request handling) when the environment is
// malformed — see config.ts's zod schema for what "malformed" covers.
function loadConfigOrExit(): AppConfig {
  try {
    return loadConfig();
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(err instanceof ConfigError ? err.message : `Failed to load configuration: ${String(err)}`);
    return process.exit(1);
  }
}

const config = loadConfigOrExit();

if (!config.bootstrapSecret) {
  // eslint-disable-next-line no-console
  console.warn('OPERATIONS_BOOTSTRAP_SECRET not set — enrollment is disabled until it is configured.');
}

const db = openDb(config.dbPath);
const repository = new OperationsRepository(
  db,
  config.enrollmentKeyWindowHours * 3_600_000,
  config.heartbeatExpectedIntervalMinutes * config.heartbeatMissedThreshold * 60_000,
  config.eventRetentionDays,
);
const monitor = new MonitorState();
const app = createApp(repository, config, db, monitor);

const retentionTimer = scheduleRetentionCleanup(repository, config.eventRetentionDays);
const nightTimer = scheduleNightCleanup(new NightStore(db), new NightWriter(db, config.eventRetentionDays));
const notifications = new NotificationStore(db);
const notificationTimer = scheduleNotificationCleanup(notifications, config, repository);
const notificationWorker = new NotificationWorker(notifications, repository, config, monitor);
notificationWorker.start();
const offlineTimer = scheduleOfflineMonitor(repository, config, monitor);
const diskTimer = scheduleDiskSpaceCheck(repository, config, monitor);
const sessionTimer = scheduleSessionCleanup(repository);

const server = app.listen(config.port, () => {
  // eslint-disable-next-line no-console
  console.log(`bsystem-operations-api listening on :${config.port}`);
});

const ingestServer =
  config.ingestPort === undefined
    ? undefined
    : createIngestApp(repository, config, db, monitor).listen(config.ingestPort, () => {
        // eslint-disable-next-line no-console
        console.log(`ingest for institutions listening on :${config.ingestPort}`);
      });
if (ingestServer) {
  // Повільний клієнт не тримає з'єднання годинами. Очікування між запитами,
  // навпаки, довше за проксі: інакше той писав би в щойно закрите.
  ingestServer.headersTimeout = 10_000;
  ingestServer.requestTimeout = 30_000;
  ingestServer.keepAliveTimeout = 150_000;
}

// Simple, direct shutdown — no hook framework needed at this codebase's
// size: stop the background timers so they can't fire mid-shutdown, stop
// accepting new connections but let in-flight ones finish, then close the
// DB handle (WAL checkpoint happens here) and exit.
const SHUTDOWN_WAIT_MS = 8_000;
let shuttingDown = false;
function shutdown(signal: NodeJS.Signals): void {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  // eslint-disable-next-line no-console
  console.log(`${signal} received, shutting down...`);

  clearInterval(retentionTimer);
  clearInterval(nightTimer);
  clearInterval(notificationTimer);
  clearInterval(offlineTimer);
  clearInterval(diskTimer);
  clearInterval(sessionTimer);

  const deliveriesDone = notificationWorker.stop();
  const ingestClosed = new Promise<void>((resolve) => (ingestServer ? ingestServer.close(() => resolve()) : resolve()));
  ingestServer?.closeIdleConnections();
  server.close(async (err) => {
    if (err) {
      // eslint-disable-next-line no-console
      console.error('Error while closing HTTP server:', err);
    }
    // Розпочата відправка встигне записати результат, інакше після запуску
    // пішов би дубль. Docker чекає на зупинку 10 с.
    await Promise.race([Promise.all([deliveriesDone, ingestClosed]), new Promise((resolve) => setTimeout(resolve, SHUTDOWN_WAIT_MS))]);
    try {
      db.close();
    } catch (dbErr) {
      // eslint-disable-next-line no-console
      console.error('Error while closing database handle:', dbErr);
    }
    process.exit(err ? 1 : 0);
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
