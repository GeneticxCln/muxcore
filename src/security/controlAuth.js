import crypto from 'node:crypto';

function safeCompare(a, b) {
  const bufA = Buffer.from(String(a || ''));
  const bufB = Buffer.from(String(b || ''));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function isLoopbackAddress(remoteAddress) {
  if (!remoteAddress) return false;
  return (
    remoteAddress === '127.0.0.1' ||
    remoteAddress === '::1' ||
    remoteAddress === '::ffff:127.0.0.1'
  );
}

function isSameLocalOrigin(originHeader, hostHeader) {
  if (!originHeader) return true; // Non-browser curl/local clients without Origin header
  try {
    const parsed = new URL(originHeader);
    if (!['http:', 'https:'].includes(parsed.protocol)) return false;
    if (hostHeader && parsed.host === hostHeader) return true;
    return ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * Middleware protecting mutating control endpoints (e.g. POST /api/refresh).
 * - Rejects cross-origin browser requests (CSRF protection).
 * - If ADMIN_TOKEN is configured, requires matching Authorization: Bearer <token> or X-Admin-Token.
 * - Otherwise requires the request to arrive from a loopback socket.
 */
export function requireControlAuth(config) {
  return (req, res, next) => {
    const fetchSite = (req.headers['sec-fetch-site'] || '').toLowerCase();
    if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
      res.status(403).json({ error: 'Cross-origin control request blocked' });
      return;
    }

    if (!isSameLocalOrigin(req.headers.origin, req.headers.host)) {
      res.status(403).json({ error: 'Invalid origin for control request' });
      return;
    }

    if (config.adminToken) {
      const auth = req.headers.authorization || '';
      const bearer = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
      const headerToken = req.headers['x-admin-token'] || '';
      const supplied = bearer || headerToken;
      if (!supplied || !safeCompare(supplied, config.adminToken)) {
        res.status(401).json({ error: 'Valid admin token required' });
        return;
      }
      next();
      return;
    }

    if (!isLoopbackAddress(req.socket?.remoteAddress)) {
      res.status(403).json({ error: 'Control endpoints are restricted to localhost unless ADMIN_TOKEN is configured' });
      return;
    }

    next();
  };
}
