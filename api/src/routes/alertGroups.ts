import { Router } from 'express';
import { configuredChannels, DESTINATIONS, plainLine } from '../alertChannels.js';
import { allTargets, coverage, groupTarget, sameChat, type AlertGroupStore } from '../alertGroups.js';
import { requireRole, requireSameOrigin } from '../auth.js';
import type { AppConfig } from '../config.js';
import type { MonitorState } from '../monitorState.js';
import type { OperationsRepository } from '../repository.js';
import { AlertGroupInput, AlertGroupUpdate } from '../schemas.js';
import { respondToTest, TEST_MESSAGE } from './alertChannels.js';

// Групи сповіщень колег. Перелік теж лише для адміністратора: у ньому chat_id.
export function createAlertGroupsRouter(
  repository: OperationsRepository,
  store: AlertGroupStore,
  config: AppConfig,
  monitor: MonitorState,
): Router {
  const router = Router();
  const adminOnly = requireRole(repository, 'admin');
  const write = [adminOnly, requireSameOrigin()];

  // Адрес вебхуків і токена у відповіді немає, лише назви.
  const list = () => {
    const targets = allTargets(repository, config);
    const servers = repository.listServers().filter(({ status }) => status === 'approved');
    const groups = repository.listAlertGroups().map((group) => ({ group, covers: coverage(repository, group) }));
    const watchers = groups.filter(
      ({ group }) => group.enabled && group.connection && targets[group.destination] !== undefined,
    );
    const sharedWatches = configuredChannels(config.alertTargets).some((channel) => repository.isAlertChannelEnabled(channel));
    return {
      groups: groups.map(({ group: { destination, ...group }, covers }) => ({
        ...group,
        configured: targets[destination] !== undefined,
        sharedChannel: sameChat(destination, DESTINATIONS, targets) ?? null,
        serverCount: servers.filter((server) => covers(server.institution_code)).length,
        ...monitor.delivery(destination),
      })),
      available: {
        telegram: config.alertTargets.telegram !== undefined,
        webhooks: config.alertGroupWebhooks.map(({ messenger, name }) => ({ messenger, name })),
      },
      // Про зникнення цих серверів не дізнається ніхто.
      uncoveredServerIds: sharedWatches
        ? []
        : servers.filter((server) => !watchers.some(({ covers }) => covers(server.institution_code))).map(({ id }) => id),
    };
  };

  router.get('/admin/alert-groups', adminOnly, (_req, res) => {
    res.status(200).json(list());
  });

  router.post('/admin/alert-groups', ...write, (req, res) => {
    const parsed = AlertGroupInput.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_request', details: parsed.error.flatten() });
      return;
    }
    const problem = store.create(parsed.data, req.authUser!.id, new Date().toISOString());
    if (problem) {
      res.status(409).json({ error: problem });
      return;
    }
    res.status(201).json(list());
  });

  router.put('/admin/alert-groups/:groupId', ...write, (req, res) => {
    const parsed = AlertGroupUpdate.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_request', details: parsed.error.flatten() });
      return;
    }
    const problem = store.update(req.params.groupId, parsed.data, req.authUser!.id, new Date().toISOString());
    if (problem) {
      res.status(problem === 'not_found' ? 404 : 409).json({ error: problem });
      return;
    }
    res.status(200).json(list());
  });

  router.delete('/admin/alert-groups/:groupId', ...write, (req, res) => {
    if (!store.delete(req.params.groupId, req.authUser!.id, new Date().toISOString())) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    res.status(200).json(list());
  });

  router.post('/admin/alert-groups/:groupId/test', ...write, (req, res, next) => {
    const group = store.get(req.params.groupId);
    if (!group) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    const target = groupTarget(group, config);
    if (target === undefined) {
      res.status(409).json({ error: 'not_configured' });
      return;
    }
    const text = `${TEST_MESSAGE}\nГрупа: ${plainLine(group.name, group.messenger)}`;
    respondToTest(monitor.deliver(group.destination, { [group.destination]: target }, text), res, next);
  });

  return router;
}
