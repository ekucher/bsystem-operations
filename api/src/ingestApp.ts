import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { AUTH_FAILURES_PER_10_MIN, limitPerServer, RequestRateLimiter, requireApiKey, tooManyRequests } from './auth.js';
import type { AppConfig } from './config.js';
import type { Db } from './db.js';
import { EnrollmentCodeStore } from './enrollmentCodes.js';
import { handleErrors } from './errorHandler.js';
import { createReadinessCheck } from './health.js';
import type { MonitorState } from './monitorState.js';
import { NotificationStore } from './notificationStore.js';
import type { OperationsRepository } from './repository.js';
import { createEventsRouter } from './routes/events.js';
import { createHeartbeatRouter } from './routes/heartbeat.js';
import { createNotificationsRouter } from './routes/notifications.js';
import { createRegisterRouter } from './routes/register.js';

const TEN_MINUTES_MS = 10 * 60_000;
// Агент за один раз віддає до 200 подій зі своєї черги.
export const EVENTS_PER_10_MIN = 600;
// Справжній сервер надсилає за добу менше мегабайта; межа не дає викраденому
// ключу заповнити диск.
export const EVENT_BYTES_PER_DAY = 50 * 1024 * 1024;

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
  app.use(logRequest);

  const notReadyReason = createReadinessCheck(db, config, monitor);
  // Без причини: маршрут публічний.
  app.get('/ready', (_req, res) => {
    const ready = notReadyReason() === null;
    res.status(ready ? 200 : 503).json({ status: ready ? 'ok' : 'error' });
  });

  const failures = new RequestRateLimiter(AUTH_FAILURES_PER_10_MIN, TEN_MINUTES_MS);
  const authenticate = requireApiKey(repository, failures);
  // Ключ і частота — до читання тіла; обсяг — після, за справжнім розміром.
  const eventGuards = [
    authenticate,
    limitPerServer(new RequestRateLimiter(EVENTS_PER_10_MIN, TEN_MINUTES_MS)),
    express.json({
      limit: '1mb',
      verify: (_req, res, body) => {
        (res as Response).locals.bodyBytes = body.length;
      },
    }),
    limitBytesPerServer(new RequestRateLimiter(EVENT_BYTES_PER_DAY, 24 * 60 * 60_000)),
  ];
  app.use('/api/v1', createRegisterRouter(new EnrollmentCodeStore(db, repository), failures));
  app.use('/api/v1', createNotificationsRouter(repository, new NotificationStore(db), config, authenticate));
  app.use('/api/v1', createEventsRouter(repository, eventGuards));
  app.use('/api/v1', createHeartbeatRouter(repository, eventGuards));

  app.use((_req: Request, res: Response) => {
    res.status(404).json({ error: 'not_found' });
  });
  app.use(handleErrors);
  return app;
}

function limitBytesPerServer(limiter: RequestRateLimiter) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const waitMs = limiter.hit(req.operationsServer!.id, (res.locals.bodyBytes as number | undefined) ?? 0);
    if (waitMs > 0) {
      tooManyRequests(res, waitMs);
      return;
    }
    next();
  };
}

// Без тіла, заголовків, ключів, адреси клієнта й самого URL: у ньому може
// бути що завгодно. Невідомі маршрути не пишуться — це сканери.
function logRequest(req: Request, res: Response, next: NextFunction): void {
  res.on('finish', () => {
    const route = (req.route as { path?: string } | undefined)?.path;
    if (route === undefined || route === '/ready') {
      return;
    }
    const notificationId = res.locals.notificationId as string | undefined;
    // eslint-disable-next-line no-console
    console.log(
      `ingest: ${req.method} ${route} ${res.statusCode}` +
        ` server=${req.operationsServer?.id ?? '-'}${notificationId ? ` notification=${notificationId}` : ''}`,
    );
  });
  next();
}
