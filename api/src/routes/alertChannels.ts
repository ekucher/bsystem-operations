import { Router, type NextFunction, type Response } from 'express';
import { ALERT_CHANNELS, AlertDeliveryError, GENERAL_CHANNELS, isDestination, type StaticDestination } from '../alertChannels.js';
import type { AlertGroupStore } from '../alertGroups.js';
import { requireRole, requireSameOrigin } from '../auth.js';
import type { AppConfig } from '../config.js';
import type { MonitorState } from '../monitorState.js';
import type { OperationsRepository } from '../repository.js';
import { AlertChannelUpdate } from '../schemas.js';

export const TEST_MESSAGE = '🔔 Перевірне повідомлення BRAVO Монітор.';

// Відмова месенджера — теж 200, із причиною.
export function respondToTest(delivery: Promise<void>, res: Response, next: NextFunction): void {
  delivery
    .then(() => res.status(200).json({ delivered: true }))
    .catch((err: unknown) => {
      if (err instanceof AlertDeliveryError) {
        res.status(200).json({ delivered: false, reason: err.reason, status: err.status ?? null });
        return;
      }
      next(err);
    });
}

export function createAlertChannelsRouter(
  repository: OperationsRepository,
  groups: AlertGroupStore,
  config: AppConfig,
  monitor: MonitorState,
): Router {
  const router = Router();
  const adminOnly = requireRole(repository, 'admin');

  // Лише «задано / не задано»: самих адрес і токенів у відповіді немає.
  const list = () => {
    const settings = repository.listAlertChannelSettings();
    const state = (channel: StaticDestination) => {
      const setting = settings.get(channel);
      return {
        channel,
        configured: config.alertTargets[channel] !== undefined,
        enabled: setting?.enabled ?? true,
        updatedAt: setting?.updatedAt ?? null,
        updatedBy: setting?.updatedBy ?? null,
        ...monitor.delivery(channel),
      };
    };
    return { channels: ALERT_CHANNELS.map(state), generalChannels: GENERAL_CHANNELS.map(state) };
  };

  router.get('/admin/alert-channels', adminOnly, (_req, res) => {
    res.status(200).json(list());
  });

  router.put('/admin/alert-channels/:channel', adminOnly, requireSameOrigin(), (req, res) => {
    const { channel } = req.params;
    if (!isDestination(channel)) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    const parsed = AlertChannelUpdate.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_request', details: parsed.error.flatten() });
      return;
    }
    if (config.alertTargets[channel] === undefined) {
      res.status(409).json({ error: 'not_configured' });
      return;
    }
    groups.setSharedEnabled(channel, parsed.data.enabled, req.authUser!.id, new Date().toISOString());
    res.status(200).json(list());
  });

  router.post('/admin/alert-channels/:channel/test', adminOnly, requireSameOrigin(), (req, res, next) => {
    const { channel } = req.params;
    if (!isDestination(channel)) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    if (config.alertTargets[channel] === undefined) {
      res.status(409).json({ error: 'not_configured' });
      return;
    }
    respondToTest(monitor.deliver(channel, config.alertTargets, TEST_MESSAGE), res, next);
  });

  return router;
}
