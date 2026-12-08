import crypto from 'node:crypto';

function safeCompare(a, b) {
  const bufA = Buffer.from(String(a || ''));
  const bufB = Buffer.from(String(b || ''));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function isLoopbackAddress(remoteAddress) {
  if (!remoteAddress) return false;
  return (
    remoteAddress === '127.0.0.1' ||
    remoteAddress === '::1' ||
    remoteAddress === '::ffff:127.0.0.1'
  );
}

const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]']);

function parseHostHeader(hostHeader) {
  if (!hostHeader) return null;
  try {
    const parsed = new URL(`http://${hostHeader}`);
    return {
      host: parsed.host.toLowerCase(),
      hostname: parsed.hostname.toLowerCase(),
      port: parsed.port || '80'
    };
  } catch {
    return null;
  }
}

function isSameLocalOrigin(originHeader, hostHeader) {
  if (!originHeader) return true; // Non-browser curl/local clients without Origin header
  try {
    const parsed = new URL(originHeader);
    if (!['http:', 'https:'].includes(parsed.protocol)) return false;
    const target = parseHostHeader(hostHeader);
    if (target) {
      if (parsed.host.toLowerCase() === target.host) return true;
      const originPort = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
      // Allow loopback aliases (localhost vs 127.0.0.1 vs [::1]) ONLY on the exact same port.
      return (
        LOOPBACK_HOSTNAMES.has(parsed.hostname.toLowerCase()) &&
        LOOPBACK_HOSTNAMES.has(target.hostname) &&
        originPort === target.port
      );
    }
    return LOOPBACK_HOSTNAMES.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function extractSuppliedToken(req, { allowQueryToken = false } = {}) {
  const auth = req.headers.authorization || '';
  const bearer = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  const headerToken = req.headers['x-admin-token'] || '';
  const queryToken = allowQueryToken && typeof req.query?.token === 'string' ? req.query.token.trim() : '';
  return bearer || headerToken || queryToken;
}

function checkSameOriginHeaders(req, res) {
  const fetchSite = (req.headers['sec-fetch-site'] || '').toLowerCase();
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
    res.status(403).json({ error: 'Cross-origin control request blocked' });
    return false;
  }

  if (!isSameLocalOrigin(req.headers.origin, req.headers.host)) {
    res.status(403).json({ error: 'Invalid origin for control request' });
    return false;
  }

  return true;
}

/**
 * Middleware protecting read-only dashboard API endpoints (/api/status, /api/sources).
 * - Rejects cross-origin browser requests.
 * - Loopback clients are permitted without a token for seamless localhost UI usage.
 * - Non-loopback clients require ADMIN_TOKEN (401) when configured, or are rejected (403) when unset.
 */
export function requireDashboardReadAuth(config, { allowHtmlShellWhenTokenSet = false, allowQueryToken = false } = {}) {
  return (req, res, next) => {
    if (!checkSameOriginHeaders(req, res)) return;

    if (isLoopbackAddress(req.socket?.remoteAddress)) {
      next();
      return;
    }

    if (!config.adminToken) {
      res.status(403).json({ error: 'Dashboard is restricted to localhost unless ADMIN_TOKEN is configured' });
      return;
    }

    if (allowHtmlShellWhenTokenSet) {
      next();
      return;
    }

    const supplied = extractSuppliedToken(req, { allowQueryToken });
    if (!supplied || !safeCompare(supplied, config.adminToken)) {
      res.status(401).json({ error: 'Valid admin token required' });
      return;
    }

    next();
  };
}

/**
 * Middleware protecting mutating control endpoints (e.g. POST /api/refresh).
 * - Rejects cross-origin browser requests (CSRF protection).
 * - If ADMIN_TOKEN is configured, requires matching Authorization: Bearer <token> or X-Admin-Token.
 * - Otherwise requires the request to arrive from a loopback socket.
 */
export function requireControlAuth(config) {
  return (req, res, next) => {
    if (!checkSameOriginHeaders(req, res)) return;

    if (config.adminToken) {
      const supplied = extractSuppliedToken(req);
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
