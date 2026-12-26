import { Router, type RequestHandler } from 'express';
import { requireApiKey } from '../auth.js';
import { PassportRequest, type PassportStore } from '../passport.js';
import type { OperationsRepository } from '../repository.js';

export function createPassportRouter(
  repository: OperationsRepository,
  passports: PassportStore,
  // Порт для закладів додає сюди обмеження й читання тіла (ingestApp.ts).
  guards: RequestHandler[] = [requireApiKey(repository)],
): Router {
  const router = Router();
  router.post('/passport', ...guards, (req, res) => {
    const parsed = PassportRequest.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_request' });
      return;
    }
    passports.save(req.operationsServer!.id, parsed.data, new Date().toISOString());
    res.status(202).json({ status: 'accepted' });
  });
  return router;
}
