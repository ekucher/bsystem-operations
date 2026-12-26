import { Router, type Request, type RequestHandler, type Response } from 'express';
import type { z } from 'zod';
import { requireRole, requireSameOrigin, requireSession } from '../auth.js';
import type { Monitor } from '../monitor.js';
import type { TagView } from '../monitorViews.js';
import type { OperationsRepository, ServerRow } from '../repository.js';
import {
  AcknowledgementRequest,
  EventPageQuery,
  FleetEventsQuery,
  InstitutionTagsRequest,
  InstitutionUpdate,
  NoteRequest,
  PeriodQuery,
  TagMergeRequest,
  TagUpdate,
} from '../schemas.js';

const DAY_MS = 24 * 60 * 60_000;
const ACKNOWLEDGE_MAX_DAYS = { work: 14, planned: 7 };
// Годинник браузера може трохи поспішати.
const CLOCK_SLACK_MS = 5 * 60_000;

// Маршрути монітора 1.1 (docs/monitor-1.1-api.md). Лише на основному порту.
export function createMonitorRouter(repository: OperationsRepository, monitor: Monitor): Router {
  const router = Router();
  const authed = requireSession(repository);
  const write = [requireRole(repository, 'admin'), requireSameOrigin()];

  // null — відповідь 400 уже надіслано.
  const parse = <T>(schema: z.ZodType<T>, value: unknown, res: Response): T | null => {
    const parsed = schema.safeParse(value);
    if (parsed.success) {
      return parsed.data;
    }
    res.status(400).json({ error: 'invalid_request', details: parsed.error.flatten() });
    return null;
  };
  const notFound = (res: Response): void => {
    res.status(404).json({ error: 'not_found' });
  };
  const onServer =
    (handle: (server: ServerRow, req: Request, res: Response) => void): RequestHandler =>
    (req, res) => {
      const server = repository.getServer(req.params.serverId);
      if (server) {
        handle(server, req, res);
      } else {
        notFound(res);
      }
    };
  const onTag =
    (handle: (tag: TagView, req: Request, res: Response) => void): RequestHandler =>
    (req, res) => {
      const tag = monitor.institutions.getTag(req.params.tagId);
      if (tag) {
        handle(tag, req, res);
      } else {
        notFound(res);
      }
    };

  // ===== Парк =====

  router.get('/admin/fleet/nights', authed, (req, res) => {
    const query = parse(PeriodQuery, req.query, res);
    if (query) {
      res.json(monitor.fleetNights(query, new Date()));
    }
  });

  router.get('/admin/fleet/status', authed, (_req, res) => {
    res.json(monitor.fleetStatus(new Date()));
  });

  router.get('/admin/events', authed, (req, res) => {
    const query = parse(FleetEventsQuery, req.query, res);
    if (query) {
      res.json(monitor.fleetEvents(query, new Date()));
    }
  });

  // ===== Сервер =====

  router.get('/admin/servers/:serverId/events', authed, onServer((server, req, res) => {
    const query = parse(EventPageQuery, req.query, res);
    if (query) {
      res.json(monitor.serverEvents(server.id, query, new Date()));
    }
  }));

  for (const [path, view] of [
    ['nights', monitor.serverNights.bind(monitor)],
    ['services', monitor.services.bind(monitor)],
    ['runs', monitor.runs.bind(monitor)],
  ] as const) {
    router.get(`/admin/servers/:serverId/${path}`, authed, onServer((server, req, res) => {
      const query = parse(PeriodQuery, req.query, res);
      if (query) {
        res.json(view(server, query, new Date()));
      }
    }));
  }

  router.get('/admin/servers/:serverId/history', authed, onServer((server, _req, res) => {
    res.json(monitor.history(server, new Date()));
  }));

  router.get('/admin/servers/:serverId/recovery', authed, onServer((server, _req, res) => {
    res.json(monitor.recovery(server, new Date()));
  }));

  router.post('/admin/servers/:serverId/notes', ...write, onServer((server, req, res) => {
    const body = parse(NoteRequest, req.body, res);
    if (body) {
      res.status(201).json(monitor.cases.addNote(server.id, body.text, req.authUser!, new Date().toISOString()));
    }
  }));

  router.put('/admin/servers/:serverId/acknowledgement', ...write, onServer((server, req, res) => {
    const body = parse(AcknowledgementRequest, req.body, res);
    if (!body) {
      return;
    }
    const now = new Date();
    const lastsMs = Date.parse(body.until) - now.getTime();
    if (lastsMs <= 0 || lastsMs > ACKNOWLEDGE_MAX_DAYS[body.kind] * DAY_MS + CLOCK_SLACK_MS) {
      res.status(400).json({ error: 'invalid_until', maxDays: ACKNOWLEDGE_MAX_DAYS[body.kind] });
      return;
    }
    if (body.kind === 'work' && body.problemKeys.length === 0) {
      res.status(400).json({ error: 'problem_keys_required' });
      return;
    }
    if (server.status !== 'approved') {
      res.status(409).json({ error: 'not_approved', status: server.status });
      return;
    }
    const until = new Date(body.until).toISOString();
    res.json(monitor.acknowledge(server, { ...body, until }, req.authUser!.id, now));
  }));

  router.delete('/admin/servers/:serverId/acknowledgement', ...write, onServer((server, req, res) => {
    monitor.cases.removeAcknowledgement(server.id, req.authUser!.id, new Date().toISOString());
    res.status(204).end();
  }));

  router.post('/admin/servers/:serverId/parts-accepted', ...write, onServer((server, req, res) => {
    if (monitor.acceptParts(server, req.authUser!.id, new Date())) {
      res.json({ status: 'accepted' });
    } else {
      res.status(409).json({ error: 'no_backup' });
    }
  }));

  // ===== Заклад =====

  router.get('/admin/institutions/:code', authed, (req, res) => {
    const institution = monitor.institution(req.params.code, new Date());
    if (institution) {
      res.json(institution);
    } else {
      notFound(res);
    }
  });

  const onInstitution =
    (handle: (code: string, req: Request, res: Response) => void): RequestHandler =>
    (req, res) => {
      const { code } = req.params;
      if (repository.listServers().some((server) => server.institution_code === code)) {
        handle(code, req, res);
      } else {
        notFound(res);
      }
    };

  router.put('/admin/institutions/:code', ...write, onInstitution((code, req, res) => {
    const body = parse(InstitutionUpdate, req.body, res);
    if (body) {
      const now = new Date();
      monitor.institutions.update(code, body, req.authUser!.id, now.toISOString());
      const { servers: _servers, ...institution } = monitor.institution(code, now)!;
      res.json(institution);
    }
  }));

  router.put('/admin/institutions/:code/tags', ...write, onInstitution((code, req, res) => {
    const body = parse(InstitutionTagsRequest, req.body, res);
    if (body) {
      res.json({ tags: monitor.institutions.setTags(code, body.names, req.authUser!.id, new Date().toISOString()) });
    }
  }));

  // ===== Теги =====

  router.get('/admin/tags', authed, (_req, res) => {
    res.json({ tags: monitor.institutions.listTags() });
  });

  router.put('/admin/tags/:tagId', ...write, onTag((tag, req, res) => {
    const body = parse(TagUpdate, req.body, res);
    if (!body) {
      return;
    }
    const result = monitor.institutions.updateTag(tag, body, req.authUser!.id, new Date().toISOString());
    if ('conflict' in result) {
      res.status(409).json({ error: 'tag_exists', tagId: result.conflict });
      return;
    }
    res.json(result.tag);
  }));

  router.delete('/admin/tags/:tagId', ...write, onTag((tag, req, res) => {
    const groups = monitor.institutions.deleteTag(tag, req.authUser!.id, new Date().toISOString());
    if (groups.length > 0) {
      res.status(409).json({ error: 'tag_in_use', groups });
      return;
    }
    res.status(204).end();
  }));

  router.post('/admin/tags/:tagId/merge', ...write, onTag((tag, req, res) => {
    const body = parse(TagMergeRequest, req.body, res);
    if (!body) {
      return;
    }
    const into = body.into === tag.id ? undefined : monitor.institutions.getTag(body.into);
    if (!into) {
      notFound(res);
      return;
    }
    monitor.institutions.mergeTag(tag, into, req.authUser!.id, new Date().toISOString());
    res.json(into);
  }));

  return router;
}
