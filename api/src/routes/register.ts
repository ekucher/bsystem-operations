import express, { Router } from 'express';
import { clientAddress, tooManyRequests, type RequestRateLimiter } from '../auth.js';
import type { EnrollmentCodeStore } from '../enrollmentCodes.js';
import { EnrollmentClaim, RegisterRequest } from '../schemas.js';

// Реєстрація за одноразовим кодом. Код — єдине, що тут перевіряється, тож
// спроби з однієї адреси обмежено ще до читання тіла.
export function createRegisterRouter(codes: EnrollmentCodeStore, failures: RequestRateLimiter): Router {
  const router = Router();
  router.post(
    '/register',
    (req, res, next) => {
      const waitMs = failures.msUntilAllowed(clientAddress(req));
      if (waitMs > 0) {
        tooManyRequests(res, waitMs);
        return;
      }
      next();
    },
    express.json({ limit: '4kb' }),
    (req, res) => {
      const parsed = RegisterRequest.safeParse(req.body);
      const claim = EnrollmentClaim.safeParse(req.header('X-Enrollment-Claim'));
      if (!parsed.success || !claim.success) {
        res.status(400).json({
          error: 'invalid_request',
          details: parsed.success ? 'X-Enrollment-Claim header is required, 16 to 200 characters' : parsed.error.flatten(),
        });
        return;
      }
      const result = codes.register({ ...parsed.data, claim: claim.data, now: new Date().toISOString() });
      if (!result.ok) {
        failures.hit(clientAddress(req));
        // Перебір навмання в журнал рядками не пише (див. ingestApp.ts).
        if (result.codeId !== null) {
          // eslint-disable-next-line no-console
          console.warn(`register: rejected for server ${parsed.data.serverId}, code ${result.codeId}: ${result.reason}`);
        }
        res.status(401).json({ error: 'code_rejected' });
        return;
      }
      const { server, apiKey } = result;
      req.operationsServer = server;
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json({
        status: server.status,
        apiKey,
        institutionCode: server.institution_code,
        institutionName: server.institution_name,
        productType: server.product_type,
      });
    },
  );
  return router;
}
