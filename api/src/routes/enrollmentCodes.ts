import { Router } from 'express';
import { requireRole, requireSameOrigin } from '../auth.js';
import type { AppConfig } from '../config.js';
import type { EnrollmentCodeStore } from '../enrollmentCodes.js';
import type { OperationsRepository } from '../repository.js';
import { EnrollmentCodeRequest } from '../schemas.js';

export function createEnrollmentCodesRouter(
  repository: OperationsRepository,
  codes: EnrollmentCodeStore,
  config: Pick<AppConfig, 'publicUrl'>,
): Router {
  const router = Router();
  const adminOnly = requireRole(repository, 'admin');

  router.get('/admin/enrollment-codes', adminOnly, (_req, res) => {
    res.status(200).json({ codes: codes.list(new Date().toISOString()) });
  });

  router.post('/admin/enrollment-codes', adminOnly, requireSameOrigin(), (req, res) => {
    const parsed = EnrollmentCodeRequest.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_request', details: parsed.error.flatten() });
      return;
    }
    const { serverId, institutionName, institutionCode, productType } = parsed.data;
    const server = serverId === undefined ? undefined : repository.getServer(serverId);
    if (serverId !== undefined && !server) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    const { code, view } = codes.issue({
      // Без serverId усі три поля обов'язкові — це перевірила схема.
      institutionCode: institutionCode ?? server!.institution_code,
      institutionName: institutionName ?? server!.institution_name ?? server!.institution_code,
      productType: productType ?? server!.product_type,
      serverId: serverId ?? null,
      adminUserId: req.authUser!.id,
      now: new Date(),
    });
    res.setHeader('Cache-Control', 'no-store');
    res.status(201).json({
      code,
      connectionString: config.publicUrl === undefined ? null : `${config.publicUrl}#${code}`,
      enrollmentCode: view,
    });
  });

  router.post('/admin/enrollment-codes/:codeId/revoke', adminOnly, requireSameOrigin(), (req, res) => {
    const now = new Date().toISOString();
    const revoked = codes.revoke(req.params.codeId, now);
    const enrollmentCode = codes.get(req.params.codeId, now);
    if (!enrollmentCode) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    if (!revoked) {
      res.status(409).json({ error: 'not_active', status: enrollmentCode.status });
      return;
    }
    res.status(200).json({ enrollmentCode });
  });

  return router;
}
