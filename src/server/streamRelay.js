import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { safeHttpRequest } from '../security/ssrf.js';
import { buildXtreamHlsSiblingUrl } from '../checker/epgService.js';
import { buildSeriesEpisodeUrl, parseEpisodeId } from '../vod/xtreamVod.js';

const SEG_TTL_SECONDS = 6 * 60 * 60; // 6 hours for signed HLS segment tokens

function signPayload(secret, payloadB64) {
  return crypto.createHmac('sha256', secret).update(payloadB64).digest('base64url').slice(0, 24);
}

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a || ''));
  const bufB = Buffer.from(String(b || ''));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Loads or generates a persistent owner-only (`0600`) relay signing secret inside
 * `dataDir/relay-secret` so Stremio stream relay tokens stay valid across restarts.
 */
export function loadOrCreateRelaySecret({ adminToken = null, dataDir = null, ephemeral = false } = {}) {
  if (adminToken && String(adminToken).trim()) {
    return String(adminToken).trim();
  }
  if (!ephemeral && dataDir) {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      const secretFile = path.join(dataDir, 'relay-secret');
      if (fs.existsSync(secretFile)) {
        const existing = fs.readFileSync(secretFile, 'utf8').trim();
        if (existing.length >= 32) return existing;
      }
      const generated = crypto.randomBytes(32).toString('hex');
      fs.writeFileSync(secretFile, `${generated}\n`, { encoding: 'utf8', mode: 0o600 });
      try {
        fs.chmodSync(secretFile, 0o600);
      } catch {
        // Ignore chmod errors on non-POSIX filesystems
      }
      return generated;
    } catch {
      // Fall back to ephemeral random secret if dataDir is not writable
    }
  }
  return crypto.randomBytes(32).toString('hex');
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

function parseHeadersJson(headersJson) {
  if (!headersJson) return {};
  try {
    const parsed = JSON.parse(headersJson);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function rewriteHlsPlaylistUrls(playlistText, baseUrl, signSegmentUrl = null) {
  const rewriteUri = (rawUri) => {
    try {
      const abs = new URL(rawUri, baseUrl).toString();
      if (typeof signSegmentUrl === 'function') {
        return signSegmentUrl(abs);
      }
      return abs;
    } catch {
      return rawUri;
    }
  };

  return playlistText
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith('#')) {
        // Rewrite URI="..." inside #EXT-X-MAP, #EXT-X-KEY, or #EXT-X-MEDIA tags
        return line.replace(/URI="([^"]+)"/gi, (_m, uri) => `URI="${rewriteUri(uri)}"`);
      }
      return rewriteUri(trimmed);
    })
    .join('\n');
}

function isRetryableStatus(statusCode) {
  return statusCode === 401 || statusCode === 403 || statusCode === 404 || statusCode === 429 || statusCode >= 500;
}

/**
 * Resolves ordered failover candidates ({ url, headers, sourceId }) for a verified relay payload.
 */
function resolveCandidates(payload, { repo, vod }) {
  const candidates = [];
  const seenUrls = new Set();
  const pushCandidate = (url, headers = {}, sourceId = null) => {
    if (!url || seenUrls.has(url)) return;
    seenUrls.add(url);
    candidates.push({ url, headers, sourceId });
  };

  if (payload.k === 'tv') {
    const primary = repo.getSourceById(Number(payload.id));
    if (!primary || !primary.is_active) return [];
    const primaryHeaders = parseHeadersJson(primary.headers_json);
    if (payload.hls) {
      const sibling = buildXtreamHlsSiblingUrl(primary.url);
      if (sibling) pushCandidate(sibling, primaryHeaders, primary.id);
    }
    pushCandidate(primary.url, primaryHeaders, primary.id);

    // Smart mirror auto-failover: include sibling active mirrors of the same channel (up to 3 total attempts)
    const mirrors = repo.getActiveStreamsForChannel(primary.channel_id) || [];
    for (const m of mirrors) {
      if (candidates.length >= 4) break;
      if (m.id === primary.id) continue;
      const mHeaders = parseHeadersJson(m.headers_json);
      pushCandidate(m.url, mHeaders, m.id);
    }
    return candidates;
  }

  if (payload.k === 'movie' && vod) {
    const movie = vod.getMovie(payload.id);
    if (!movie) return [];
    const mirrors = Array.isArray(movie.mirrors) && movie.mirrors.length > 0
      ? movie.mirrors
      : [{ streamUrl: movie.streamUrl }];
    const startIdx = Math.max(0, Number(payload.m) || 0);
    const ordered = [...mirrors.slice(startIdx), ...mirrors.slice(0, startIdx)];
    for (const m of ordered.slice(0, 3)) {
      if (m?.streamUrl) pushCandidate(m.streamUrl, {}, null);
    }
    return candidates;
  }

  if (payload.k === 'ep' && vod) {
    const parsed = parseEpisodeId(payload.id);
    const portal = parsed ? vod.portals.get(parsed.portalId) : null;
    if (parsed && portal) {
      pushCandidate(buildSeriesEpisodeUrl(portal.url, parsed.episodeId, parsed.extension), {}, null);
    }
    return candidates;
  }

  if (payload.k === 'seg') {
    const nowSec = Math.floor(Date.now() / 1000);
    if (typeof payload.u !== 'string' || !/^https?:\/\//i.test(payload.u)) return [];
    if (payload.exp && Number(payload.exp) < nowSec) return [];
    let headers = {};
    if (payload.sid) {
      const src = repo.getSourceById(Number(payload.sid));
      if (src) headers = parseHeadersJson(src.headers_json);
    }
    pushCandidate(payload.u, headers, payload.sid || null);
    return candidates;
  }

  return [];
}

/**
 * Shared SSRF-safe stream relay handler with mirror auto-failover, HLS segment
 * proxying, Range forwarding, and concurrent connection caps.
 */
export function createRelayExecutor({ config, signer }) {
  const maxConcurrent = Math.max(1, Number(config.relayMaxConcurrent) || 8);
  let activeConnections = 0;

  return async function executeRelay(req, res, candidates, { isSegment = false } = {}) {
    if (!Array.isArray(candidates) || candidates.length === 0) {
      res.status(404).end('stream unavailable');
      return;
    }

    const cap = isSegment ? maxConcurrent * 2 : maxConcurrent;
    if (activeConnections >= cap) {
      res.setHeader('Retry-After', '5');
      res.status(503).end('relay connection limit reached');
      return;
    }

    activeConnections += 1;
    let released = false;
    const releaseSlot = () => {
      if (!released) {
        released = true;
        activeConnections = Math.max(0, activeConnections - 1);
      }
    };
    res.on('close', releaseSlot);
    res.on('finish', releaseSlot);

    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) {
        abortController.abort(new Error('CLIENT_DISCONNECTED'));
      }
    });

    let upstream = null;
    let chosenCandidate = null;
    let lastErr = null;

    for (let i = 0; i < candidates.length; i += 1) {
      const candidate = candidates[i];
      const upstreamHeaders = {
        'User-Agent': config.defaultUserAgent,
        Accept: '*/*',
        ...(candidate.headers || {})
      };
      if (req.headers.range) {
        upstreamHeaders.Range = req.headers.range;
      }

      try {
        const attempt = await safeHttpRequest(
          candidate.url,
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

        const hasNext = i + 1 < candidates.length;
        if (hasNext && isRetryableStatus(attempt.statusCode)) {
          attempt.body.on('error', () => {});
          attempt.body.destroy();
          lastErr = new Error(`HTTP ${attempt.statusCode}`);
          continue;
        }

        upstream = attempt;
        chosenCandidate = candidate;
        break;
      } catch (err) {
        lastErr = err;
        if (abortController.signal.aborted) break;
      }
    }

    if (!upstream) {
      releaseSlot();
      if (!res.headersSent) {
        res.status(502).end(`upstream error: ${lastErr?.code || lastErr?.message || 'failed'}`);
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
        const relayBase = resolveRelayBaseUrl(req, config);
        const signSeg = signer && config.relayProxyHlsSegments !== false
          ? (absUrl) => {
              const segToken = signer.sign({
                k: 'seg',
                u: absUrl,
                sid: chosenCandidate?.sourceId || null,
                exp: Math.floor(Date.now() / 1000) + SEG_TTL_SECONDS
              });
              return `${relayBase}/play/${segToken}`;
            }
          : null;
        const rewritten = rewriteHlsPlaylistUrls(Buffer.concat(chunks, total).toString('utf8'), upstream.finalUrl, signSeg);
        res.status(upstream.statusCode);
        res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.send(rewritten);
      } catch {
        if (!res.headersSent) res.status(502).end('playlist relay failed');
      } finally {
        releaseSlot();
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
      releaseSlot();
      return;
    }

    upstream.body.on('error', () => {
      releaseSlot();
      if (!res.writableEnded) res.destroy();
    });
    res.on('close', () => {
      if (!upstream.body.destroyed) upstream.body.destroy();
      releaseSlot();
    });
    upstream.body.pipe(res);
  };
}

/**
 * Opt-in, SSRF-protected, HMAC-signed stream relay with:
 *  - Persistent signing secret across restarts
 *  - Signed HLS segment & child playlist proxying (fixes HTTPS mixed-content & custom headers)
 *  - Automatic mirror failover on upstream 401/403/404/429/5xx or connect error
 *  - Concurrent stream limit to protect Xtream max_connections accounts
 */
export function createStreamRelayRouter({ repo, vod, config, signer, executeRelay = null }) {
  const router = express.Router();
  const relayFn = executeRelay || createRelayExecutor({ config, signer });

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

    const candidates = resolveCandidates(payload, { repo, vod });
    await relayFn(req, res, candidates, { isSegment: payload.k === 'seg' });
  });

  return router;
}
