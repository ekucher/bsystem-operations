import type { NextFunction, Request, Response } from 'express';

// Last-resort safety net (4-arg signature is how Express recognizes an
// error handler): catches anything that reaches `next(err)`, notably
// rejections forwarded by asyncHandler (see asyncHandler.ts) from any
// async route handler. Without this, Express 4's default error handler
// would still respond, but by echoing the error's message/stack back
// to the client — logging the real error server-side and returning a
// generic message here is the difference between an internal detail
// leak and a safe, opaque failure.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function handleErrors(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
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
}
