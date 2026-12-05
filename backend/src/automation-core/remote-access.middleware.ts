import { NextFunction, Request, Response } from 'express';

function isLoopbackAddress(rawIp: string | undefined): boolean {
  const ip = (rawIp || '').trim().toLowerCase();
  if (!ip) return true;
  if (
    ip === '127.0.0.1' ||
    ip === '::1' ||
    ip === '::ffff:127.0.0.1' ||
    ip === 'localhost'
  ) {
    return true;
  }
  return false;
}

export function createRemoteAccessMiddleware() {
  return (req: Request, res: Response, next: NextFunction) => {
    const requiredPin = (process.env.REMOTE_ACCESS_PIN || '').trim();
    if (!requiredPin) {
      next();
      return;
    }

    const urlPath = (req.originalUrl || req.url || '').split('?')[0];
    if (
      !urlPath.startsWith('/api/') ||
      urlPath === '/api/automation-core/remote-auth/verify'
    ) {
      next();
      return;
    }

    const remoteIp =
      req.socket?.remoteAddress || req.ip || (req.connection as { remoteAddress?: string })?.remoteAddress;
    const forwardedFor = String(req.headers['x-forwarded-for'] || '').trim();
    const hostHeader = String(req.headers.host || '').split(':')[0].toLowerCase();

    if (
      !forwardedFor &&
      isLoopbackAddress(remoteIp) &&
      (hostHeader === 'localhost' || hostHeader === '127.0.0.1' || !hostHeader)
    ) {
      next();
      return;
    }

    const providedPin = String(
      req.headers['x-remote-pin'] ||
        (typeof req.query.pin === 'string' ? req.query.pin : '') ||
        '',
    ).trim();

    if (providedPin && providedPin === requiredPin) {
      next();
      return;
    }

    res.status(401).json({
      ok: false,
      pinRequired: true,
      error: 'Valid X-Remote-Pin required for remote API access',
    });
  };
}
