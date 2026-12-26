import express, { Router, type RequestHandler } from 'express';
import { ALERT_CHANNELS, GENERAL_CHANNELS, type StaticDestination } from '../alertChannels.js';
import { allTargets, coverage, groupRecipients, wantsSeverity, type MessengerConfig } from '../alertGroups.js';
import { limitPerServer, RequestRateLimiter, requireApiKey, requireSession } from '../auth.js';
import type { NotificationStore } from '../notificationStore.js';
import type { OperationsRepository } from '../repository.js';
import { NotificationId, NotificationListQuery, NotificationRequest, type NotificationRoute } from '../schemas.js';

const TEN_MINUTES_MS = 10 * 60_000;
export const NOTIFICATIONS_PER_10_MIN = 120;
// Тримає базу малою, навіть якщо ключ одного закладу викрадено.
export const NOTIFICATIONS_PER_DAY = 1000;

const CHANNELS_OF: Record<NotificationRoute, readonly StaticDestination[]> = {
  alerts: ALERT_CHANNELS,
  general: GENERAL_CHANNELS,
};

export function createNotificationsRouter(
  repository: OperationsRepository,
  store: NotificationStore,
  config: MessengerConfig,
  authenticate: RequestHandler = requireApiKey(repository),
): Router {
  const router = Router();

  // Тіло читається лише після перевірки ключа й частоти.
  router.post(
    '/notifications',
    authenticate,
    limitPerServer(
      new RequestRateLimiter(NOTIFICATIONS_PER_10_MIN, TEN_MINUTES_MS),
      new RequestRateLimiter(NOTIFICATIONS_PER_DAY, 24 * 60 * 60_000),
    ),
    express.json({ limit: '16kb' }),
    (req, res) => {
      const parsed = NotificationRequest.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request', details: parsed.error.flatten() });
        return;
      }
      res.locals.notificationId = parsed.data.notificationId;
      const server = req.operationsServer!;
      const now = new Date();
      const shared = CHANNELS_OF[parsed.data.route]
        .filter((channel) => config.alertTargets[channel] !== undefined)
        .map((channel) => ({ channel, enabled: repository.isAlertChannelEnabled(channel) }));
      // Групи обираються за важливістю, а не за route.
      const groups = groupRecipients(
        repository
          .listAlertGroups()
          .filter((group) => wantsSeverity(group, parsed.data.severity) && coverage(repository, group)(server.institution_code)),
        shared.filter(({ enabled }) => enabled).map(({ channel }) => channel),
        allTargets(repository, config),
      ).map((channel) => ({ channel, enabled: true }));
      store.accept(server.id, parsed.data, [...shared, ...groups], now);
      repository.touchLastSeen(
        server.id,
        now.toISOString(),
        { bravoVersion: parsed.data.bravoVersion },
        parsed.data.occurredAt,
      );
      res.status(202).json({ status: 'accepted' });
    },
  );

  router.get(
    '/notifications/:notificationId',
    authenticate,
    limitPerServer(new RequestRateLimiter(NOTIFICATIONS_PER_10_MIN, TEN_MINUTES_MS)),
    (req, res) => {
      const id = NotificationId.safeParse(req.params.notificationId);
      const state = id.success ? store.state(req.operationsServer!.id, id.data) : undefined;
      if (!id.success || !state) {
        res.status(404).json({ error: 'not_found' });
        return;
      }
      res.locals.notificationId = id.data;
      res.status(200).json({ notificationId: id.data, ...state });
    },
  );

  return router;
}

export function createAdminNotificationsRouter(repository: OperationsRepository, store: NotificationStore): Router {
  const router = Router();
  router.get('/admin/notifications', requireSession(repository), (req, res) => {
    const query = NotificationListQuery.safeParse(req.query);
    if (!query.success) {
      res.status(400).json({ error: 'invalid_request', details: query.error.flatten() });
      return;
    }
    res.status(200).json(store.list(query.data));
  });
  return router;
}
