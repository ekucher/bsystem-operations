import { Router, type RequestHandler } from 'express';
import { requireApiKey } from '../auth.js';
import type { OperationsRepository } from '../repository.js';
import { EventCategory, EventRequest, UnrecognizedEventRequest, type EventPayload } from '../schemas.js';

// Grilling Q18: Operations receives every event (SUCCESS included),
// independent of the agent's Discord NotificationMode — that filtering
// stays entirely on the BRAVO.Notifications side.
export function createEventsRouter(
  repository: OperationsRepository,
  // Порт для закладів додає сюди обмеження й читання тіла (ingestApp.ts).
  guards: RequestHandler[] = [requireApiKey(repository)],
): Router {
  const router = Router();

  // Per-route, not router.use() — see admin.ts for why a blanket
  // path-less middleware on a router sharing '/api/v1' with sibling
  // routers is unsafe.
  router.post('/events', ...guards, (req, res) => {
    // Категорія зводиться до звичайного вигляду ще до вибору схеми: інакше
    // «' health '» обійшла б перевірку тіла й потрапила в потік health.
    const raw = req.body as { category?: unknown } | undefined;
    const body = typeof raw?.category === 'string' ? { ...raw, category: raw.category.trim() } : raw;
    const known = EventCategory.safeParse(body?.category).success;
    const parsed = known ? EventRequest.safeParse(body) : UnrecognizedEventRequest.safeParse(body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_request', details: parsed.error.flatten() });
      return;
    }
    const now = new Date().toISOString();
    const { exitCode } = parsed.data;
    const payload: EventPayload = parsed.data.payload;
    if (known && exitCode !== undefined && payload.details?.exitCode === undefined) {
      payload.details = { ...payload.details, exitCode };
    }
    const server = req.operationsServer!;
    repository.insertEvent({
      serverId: server.id,
      category: parsed.data.category,
      severity: parsed.data.severity,
      payload,
      now,
      eventId: parsed.data.eventId,
      occurredAt: parsed.data.occurredAt,
      maxPayloadBytes: res.locals.maxPayloadBytes as number | undefined,
    });
    repository.touchLastSeen(server.id, now, parsed.data, parsed.data.occurredAt);
    res.status(202).json({ status: 'accepted' });
  });

  return router;
}
