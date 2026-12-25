import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import type { AppConfig } from './config.js';
import type { Db } from './db.js';
import { AUTH_FAILURES_PER_10_MIN, RequestRateLimiter } from './auth.js';
import { EnrollmentCodeStore } from './enrollmentCodes.js';
import { createHealthRouter } from './health.js';
import { MonitorState } from './monitorState.js';
import { NotificationStore } from './notificationStore.js';
import type { OperationsRepository } from './repository.js';
import { createAdminRouter } from './routes/admin.js';
import { createAlertChannelsRouter } from './routes/alertChannels.js';
import { createAuthRouter } from './routes/auth.js';
import { createEnrollmentCodesRouter } from './routes/enrollmentCodes.js';
import { createEnrollRouter } from './routes/enroll.js';
import { createEventsRouter } from './routes/events.js';
import { createHeartbeatRouter } from './routes/heartbeat.js';
import { createAdminNotificationsRouter, createNotificationsRouter } from './routes/notifications.js';
import { createRegisterRouter } from './routes/register.js';

// Separated from index.ts so tests can build an app against an in-memory
// repository without binding a port. `db` is passed alongside
// `repository` (rather than reaching into it) because OperationsRepository
// keeps its Db handle private — the health router's readiness check is
// the one place outside the repository that needs a raw handle to probe.
export function createApp(
  repository: OperationsRepository,
  config: AppConfig,
  db: Db,
  monitor: MonitorState = new MonitorState(),
): Express {
  const app = express();
  // Default is exactly one hop (config.trustProxyHops): the API container
  // publishes no host port at all (see docker-compose.yml) and is
  // reachable ONLY through the bundled nginx (`ui`) container. Agents
  // require HTTPS, so production adds a TLS-terminating proxy in front of
  // that nginx — set TRUST_PROXY_HOPS=2 there, otherwise req.ip is the
  // TLS proxy's address for everyone and one attacker's failed logins
  // lock all users out through the per-IP limiter. `1` makes Express read
  // `X-Forwarded-For`'s rightmost entry (the one nginx itself set from
  // the real client's socket address, see proxy_set_header X-Forwarded-For
  // in ui/nginx.conf) into req.ip, and ignore anything a client tries to
  // prepend to that header. Leaving this unset would make req.ip always
  // resolve to nginx's own docker-internal address (every request looks
  // like it's from the same "client", making the per-IP login limiter in
  // auth.ts useless); setting it to `true` (trust any depth) would let a
  // client's own X-Forwarded-For value be used directly, trivially
  // spoofable to bypass that same limiter.
  app.set('trust proxy', config.trustProxyHops);
  const notifications = new NotificationStore(db);
  const codes = new EnrollmentCodeStore(db, repository);
  // До загального express.json(): ці маршрути читають тіло самі, після
  // перевірок і з меншою межею.
  app.use('/api/v1', createNotificationsRouter(repository, notifications, config));
  app.use('/api/v1', createRegisterRouter(codes, new RequestRateLimiter(AUTH_FAILURES_PER_10_MIN, 10 * 60_000)));
  // 1mb = nginx's default client_max_body_size: one limit end to end.
  app.use(express.json({ limit: '1mb' }));
  app.use(createHealthRouter(db, config, monitor));
  app.use('/api/v1', createAuthRouter(repository, config));
  app.use('/api/v1', createEnrollRouter(repository, config));
  app.use('/api/v1', createAdminRouter(repository, config));
  app.use('/api/v1', createAlertChannelsRouter(repository, config, monitor));
  app.use('/api/v1', createEnrollmentCodesRouter(repository, codes, config));
  app.use('/api/v1', createAdminNotificationsRouter(repository, notifications));
  app.use('/api/v1', createEventsRouter(repository));
  app.use('/api/v1', createHeartbeatRouter(repository));

  // Last-resort safety net (4-arg signature is how Express recognizes an
  // error handler): catches anything that reaches `next(err)`, notably
  // rejections forwarded by asyncHandler (see asyncHandler.ts) from any
  // async route handler. Without this, Express 4's default error handler
  // would still respond, but by echoing the error's message/stack back
  // to the client — logging the real error server-side and returning a
  // generic message here is the difference between an internal detail
  // leak and a safe, opaque failure.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    // A malformed or oversized body (body-parser error with a 4xx
    // `status`) is the client's fault. Answering 500 would make the BRAVO
    // agent treat it as an outage and retry the same event forever,
    // blocking its outbox; a 4xx moves the event to its dead-letter.
    const status = (err as { status?: unknown } | null)?.status;
    if (typeof status === 'number' && status >= 400 && status < 500 && !res.headersSent) {
      res.status(status).json({ error: status === 413 ? 'payload_too_large' : 'invalid_request' });
      return;
    }
    // eslint-disable-next-line no-console
    console.error('Unhandled error in request pipeline:', err);
    if (res.headersSent) {
      res.end();
      return;
    }
    res.status(500).json({ error: 'internal_error' });
  });

  return app;
}
