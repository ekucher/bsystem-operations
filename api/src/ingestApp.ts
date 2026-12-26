import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { AUTH_FAILURES_PER_10_MIN, limitPerServer, RequestRateLimiter, requireApiKey, tooManyRequests } from './auth.js';
import type { AppConfig } from './config.js';
import type { Db } from './db.js';
import { EnrollmentCodeStore } from './enrollmentCodes.js';
import { BRIEF_PAYLOAD_BYTES } from './eventPayload.js';
import { handleErrors } from './errorHandler.js';
import { createReadinessCheck } from './health.js';
import type { MonitorState } from './monitorState.js';
import { NotificationStore } from './notificationStore.js';
import type { OperationsRepository } from './repository.js';
import { createEventsRouter } from './routes/events.js';
import { createHeartbeatRouter } from './routes/heartbeat.js';
import { createPassportRouter } from './routes/passport.js';
import { PassportStore } from './passport.js';
import { createNotificationsRouter } from './routes/notifications.js';
import { createRegisterRouter } from './routes/register.js';

const TEN_MINUTES_MS = 10 * 60_000;
// Агент за один раз віддає до 200 подій зі своєї черги.
export const EVENTS_PER_10_MIN = 600;
// Скільки місця в базі можуть зайняти події одного сервера за добу. Справжній
// займає менше мегабайта. Понад це події коротшають до суті, а понад другу межу
// чекають у черзі агента.
export const EVENT_BYTES_PER_DAY = 5 * 1024 * 1024;
export const EVENT_BYTES_PER_DAY_BRIEF = 6 * 1024 * 1024;
const DAY_MS = 24 * 60 * 60_000;

// Застосунок для закладів на окремому порту, єдиний, що може бути видимим з
// інтернету. Входу, /admin, /enroll і dashboard тут немає взагалі, а не
// заборонено: помилка в налаштуванні проксі їх не відкриє.
export function createIngestApp(
  repository: OperationsRepository,
  config: AppConfig,
  db: Db,
  monitor: MonitorState,
): Express {
  const app = express();
  app.disable('x-powered-by');
  // Перед портом стоїть рівно один проксі — той, що тримає TLS.
  app.set('trust proxy', 1);
  app.use(createRequestLog());

  const notReadyReason = createReadinessCheck(db, config, monitor);
  // Без причини: маршрут публічний.
  app.get('/ready', (_req, res) => {
    const ready = notReadyReason() === null;
    res.status(ready ? 200 : 503).json({ status: ready ? 'ok' : 'error' });
  });

  // Окремі лічильники: хибні ключі сусідів за тією ж адресою не мають
  // заважати підключенню.
  const failures = () => new RequestRateLimiter(AUTH_FAILURES_PER_10_MIN, TEN_MINUTES_MS);
  const authenticate = requireApiKey(repository, failures());
  // Усе це — до читання тіла.
  const eventGuards = [authenticate, limitPerServer(new RequestRateLimiter(EVENTS_PER_10_MIN, TEN_MINUTES_MS))];
  app.use('/api/v1', createRegisterRouter(new EnrollmentCodeStore(db, repository), failures()));
  app.use('/api/v1', createNotificationsRouter(repository, new NotificationStore(db), config, authenticate));
  // Обсяг — ще раз після тіла: поки воно надходило, місце могли зайняти
  // паралельні запити. Звідси до запису в базу все синхронне.
  const storedBytes = limitStoredBytes(repository);
  app.use(
    '/api/v1',
    createEventsRouter(repository, [...eventGuards, storedBytes, express.json({ limit: '1mb' }), storedBytes]),
  );
  app.use('/api/v1', createHeartbeatRouter(repository, [...eventGuards, express.json({ limit: '4kb' })]));
  app.use('/api/v1', createPassportRouter(repository, new PassportStore(db), [...eventGuards, express.json({ limit: '16kb' })]));

  app.use((_req: Request, res: Response) => {
    res.status(404).json({ error: 'not_found' });
  });
  app.use(handleErrors);
  return app;
}

function limitStoredBytes(repository: OperationsRepository) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const used = repository.storedEventBytes(req.operationsServer!.id, new Date(Date.now() - DAY_MS).toISOString());
    if (used >= EVENT_BYTES_PER_DAY_BRIEF) {
      // Вікно ковзне: місце звільняється поступово.
      tooManyRequests(res, 60 * 60_000);
      return;
    }
    res.locals.maxPayloadBytes = used >= EVENT_BYTES_PER_DAY ? BRIEF_PAYLOAD_BYTES : undefined;
    next();
  };
}

const LOG_SUMMARY_MS = 60_000;

// Журнал без тіла, заголовків, ключів, адреси клієнта й самого URL: у ньому
// може бути що завгодно. Невідомі маршрути не пишуться — це сканери. Запити без
// чинного ключа й відхилені за частотою підсумовуються раз на хвилину: інакше
// ними можна було б витіснити з журналу решту.
function createRequestLog() {
  const counts = new Map<string, number>();
  const flush = (): void => {
    for (const [line, count] of counts) {
      // eslint-disable-next-line no-console
      console.log(`${line} count=${count}`);
    }
    counts.clear();
  };
  return (req: Request, res: Response, next: NextFunction): void => {
    res.on('finish', () => {
      const route = (req.route as { path?: string } | undefined)?.path;
      if (route === undefined || route === '/ready') {
        return;
      }
      const serverId = req.operationsServer?.id;
      const line = `ingest: ${req.method} ${route} ${res.statusCode} server=${serverId ?? '-'}`;
      if (serverId === undefined || res.statusCode === 429) {
        if (counts.size === 0) {
          setTimeout(flush, LOG_SUMMARY_MS).unref();
        }
        counts.set(line, (counts.get(line) ?? 0) + 1);
        return;
      }
      const notificationId = res.locals.notificationId as string | undefined;
      // eslint-disable-next-line no-console
      console.log(`${line}${notificationId ? ` notification=${notificationId}` : ''}`);
    });
    next();
  };
}
