import crypto from 'node:crypto';
import express from 'express';
import { safeHttpRequest } from '../security/ssrf.js';
import { buildXtreamHlsSiblingUrl } from '../checker/epgService.js';
import { buildSeriesEpisodeUrl, parseEpisodeId } from '../vod/xtreamVod.js';

function signPayload(secret, payloadB64) {
  return crypto.createHmac('sha256', secret).update(payloadB64).digest('base64url').slice(0, 24);
}

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a || ''));
  const bufB = Buffer.from(String(b || ''));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function createRelayTokenSigner(secret = null) {
  const key = secret || crypto.randomBytes(32).toString('hex');
  return {
    sign(payload) {
      const b64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
      const sig = signPayload(key, b64);
      return `${b64}.${sig}`;
    },
    verify(token) {
      const raw = String(token || '');
      const dot = raw.lastIndexOf('.');
      if (dot <= 0) return null;
      const b64 = raw.slice(0, dot);
      const sig = raw.slice(dot + 1);
      if (!safeEqual(sig, signPayload(key, b64))) return null;
      try {
        const parsed = JSON.parse(Buffer.from(b64, 'base64url').toString('utf8'));
        return parsed && typeof parsed === 'object' ? parsed : null;
      } catch {
        return null;
      }
    }
  };
}

/**
 * Resolves the externally reachable base URL for building relay links so requests arriving
 * via localhost use `http://127.0.0.1:PORT` and requests via the secret HTTPS tunnel use
 * `https://<host>/<secret>`.
 */
export function resolveRelayBaseUrl(req, config) {
  const forwardedBase = req.headers['x-relay-base'];
  if (typeof forwardedBase === 'string' && /^https?:\/\/[^/\s]+/i.test(forwardedBase)) {
    return forwardedBase.replace(/\/+$/, '');
  }
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || `${config.host}:${config.port}`).split(',')[0].trim();
  const prefix = typeof req.headers['x-forwarded-prefix'] === 'string' ? req.headers['x-forwarded-prefix'].replace(/\/+$/, '') : '';
  return `${proto}://${host}${prefix}`;
}

function rewriteHlsPlaylistUrls(playlistText, baseUrl) {
  return playlistText
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith('#')) {
        // Rewrite URI="..." inside #EXT-X-MAP or #EXT-X-MEDIA tags
        return line.replace(/URI="([^"]+)"/gi, (_m, uri) => {
          try {
            return `URI="${new URL(uri, baseUrl).toString()}"`;
          } catch {
            return _m;
          }
        });
      }
      try {
        return new URL(trimmed, baseUrl).toString();
      } catch {
        return line;
      }
    })
    .join('\n');
}

/**
 * Opt-in, SSRF-protected, HMAC-signed stream relay.
 * NEVER proxies arbitrary URLs: every token resolves strictly to an active DB source or VOD item.
 */
export function createStreamRelayRouter({ repo, vod, config, signer }) {
  const router = express.Router();

  const cors = (req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', '*');
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  };

  router.options('/play/:token', cors);
  router.get('/play/:token', cors, async (req, res) => {
    const payload = signer.verify(req.params.token);
    if (!payload) {
      res.status(403).end('invalid relay token');
      return;
    }

    let targetUrl = null;
    let customHeaders = {};

    if (payload.k === 'tv') {
      const source = repo.getSourceById(Number(payload.id));
      if (!source || !source.is_active) {
        res.status(404).end('source unavailable');
        return;
      }
      targetUrl = payload.hls ? (buildXtreamHlsSiblingUrl(source.url) || source.url) : source.url;
      if (source.headers_json) {
        try {
          const parsed = JSON.parse(source.headers_json);
          if (parsed && typeof parsed === 'object') customHeaders = parsed;
        } catch {
          // Ignore malformed headers
        }
      }
    } else if (payload.k === 'movie' && vod) {
      const movie = vod.getMovie(payload.id);
      if (!movie) {
        res.status(404).end('movie unavailable');
        return;
      }
      const mirrors = Array.isArray(movie.mirrors) && movie.mirrors.length > 0
        ? movie.mirrors
        : [{ streamUrl: movie.streamUrl }];
      const chosen = mirrors[Number(payload.m) || 0] || mirrors[0];
      targetUrl = chosen?.streamUrl || null;
    } else if (payload.k === 'ep' && vod) {
      const parsed = parseEpisodeId(payload.id);
      const portal = parsed ? vod.portals.get(parsed.portalId) : null;
      if (parsed && portal) {
        targetUrl = buildSeriesEpisodeUrl(portal.url, parsed.episodeId, parsed.extension);
      }
    }

    if (!targetUrl) {
      res.status(404).end('stream not found');
      return;
    }

    const upstreamHeaders = {
      'User-Agent': config.defaultUserAgent,
      Accept: '*/*',
      ...customHeaders
    };
    if (req.headers.range) {
      upstreamHeaders.Range = req.headers.range;
    }

    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) {
        abortController.abort(new Error('CLIENT_DISCONNECTED'));
      }
    });

    let upstream;
    try {
      upstream = await safeHttpRequest(
        targetUrl,
        {
          method: req.method === 'HEAD' ? 'HEAD' : 'GET',
          headers: upstreamHeaders,
          timeoutMs: Math.max(10000, config.httpTimeoutMs),
          signal: abortController.signal
        },
        {
          allowPrivateHosts: config.allowPrivateHosts,
          trustedPrivateCidrs: config.trustedPrivateCidrs,
          maxRedirects: config.maxRedirects
        }
      );
    } catch (err) {
      if (!res.headersSent) {
        res.status(502).end(`upstream error: ${err.code || err.message}`);
      }
      return;
    }

    const ct = String(upstream.headers['content-type'] || '');
    const isHls = ct.toLowerCase().includes('mpegurl') || /\.m3u8(\?|$)/i.test(upstream.finalUrl);

    if (isHls && upstream.statusCode >= 200 && upstream.statusCode < 300 && req.method !== 'HEAD') {
      try {
        const chunks = [];
        let total = 0;
        for await (const chunk of upstream.body) {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          total += buf.length;
          if (total > 2 * 1024 * 1024) {
            upstream.body.destroy();
            break;
          }
          chunks.push(buf);
        }
        const rewritten = rewriteHlsPlaylistUrls(Buffer.concat(chunks, total).toString('utf8'), upstream.finalUrl);
        res.status(upstream.statusCode);
        res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.send(rewritten);
      } catch {
        if (!res.headersSent) res.status(502).end('playlist relay failed');
      }
      return;
    }

    res.status(upstream.statusCode);
    for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
      if (upstream.headers[h]) res.setHeader(h, upstream.headers[h]);
    }
    res.setHeader('Cache-Control', 'no-store');

    if (req.method === 'HEAD') {
      upstream.body.on('error', () => {});
      upstream.body.destroy();
      res.end();
      return;
    }

    upstream.body.on('error', () => {
      if (!res.writableEnded) res.destroy();
    });
    res.on('close', () => {
      if (!upstream.body.destroyed) upstream.body.destroy();
    });
    upstream.body.pipe(res);
  });

  return router;
}
