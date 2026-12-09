import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { safeHttpRequest } from '../security/ssrf.js';
import { isLoopbackAddress } from '../security/controlAuth.js';
import { buildXtreamHlsSiblingUrl } from '../checker/epgService.js';
import { headersForOrigin } from '../checker/httpStages.js';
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
  const fromLoopback = isLoopbackAddress(req.socket?.remoteAddress || '');
  if (fromLoopback) {
    const forwardedBase = req.headers['x-relay-base'];
    if (typeof forwardedBase === 'string') {
      try {
        const parsed = new URL(forwardedBase.trim());
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
          return parsed.toString().replace(/\/+$/, '');
        }
      } catch {
        // Ignore malformed x-relay-base
      }
    }
    const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || `${config.host}:${config.port}`).split(',')[0].trim();
    const prefix = typeof req.headers['x-forwarded-prefix'] === 'string' ? req.headers['x-forwarded-prefix'].replace(/\/+$/, '') : '';
    if (proto === 'http' || proto === 'https') {
      return `${proto}://${host}${prefix}`;
    }
  }
  const proto = req.protocol === 'https' ? 'https' : 'http';
  const host = String(req.headers.host || `${config.host}:${config.port}`).split(',')[0].trim();
  return `${proto}://${host}`;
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
      if (src) headers = headersForOrigin(parseHeadersJson(src.headers_json), src.url, payload.u);
    }
    pushCandidate(payload.u, headers, payload.sid || null);
    return candidates;
  }

  return [];
}

function detectClientName(userAgent) {
  const ua = String(userAgent || '').toLowerCase();
  if (!ua) return 'Unknown';
  if (ua.includes('stremio')) return 'Stremio';
  if (ua.includes('kodi')) return 'Kodi';
  if (ua.includes('mpv')) return 'MPV';
  if (ua.includes('vlc')) return 'VLC';
  if (ua.includes('plex')) return 'Plex';
  if (ua.includes('jellyfin')) return 'Jellyfin';
  if (ua.includes('emby')) return 'Emby';
  if (ua.includes('tivimate')) return 'TiviMate';
  if (ua.includes('iptvnator')) return 'IPTVnator';
  if (ua.includes('ffmpeg') || ua.includes('lavf')) return 'FFmpeg';
  if (ua.includes('chrome') || ua.includes('firefox') || ua.includes('safari') || ua.includes('mozilla')) return 'Browser';
  return ua.slice(0, 24);
}

function safeHostFromUrl(rawUrl) {
  try { return new URL(rawUrl).host; } catch { return 'unknown'; }
}

/**
 * Shared SSRF-safe stream relay handler with:
 *  - Stream Multiplexing (Dispatcharr-style 1 upstream -> N viewers for live TS streams)
 *  - Live Active Sessions & Bandwidth Telemetry (Masqueradarr-style)
 *  - Runtime QoS Recording (Tuliprox-style playback reliability tracking)
 *  - Mirror Auto-Failover, Signed HLS Segment Proxying, Range Forwarding & Concurrency Caps
 */
export function createRelayExecutor({ config, signer, repo = null }) {
  let activeUpstreamConnections = 0;
  let nextSessionSeq = 1;
  let totalMultiplexedSaves = 0;

  // Map<sessionId, SessionRecord>
  const activeSessions = new Map();
  // Map<hubKey, MultiplexHub> (live continuous streams keyed by `src:${sourceId}`)
  const multiplexHubs = new Map();
  // Map<hubKey, Promise<MultiplexHub | null>> to coalesce concurrent initial joins
  const pendingHubs = new Map();

  function getMaxConcurrent() {
    return Math.max(1, Number(config.relayMaxConcurrent) || 8);
  }

  function computeBitrateKbps(session) {
    const now = Date.now();
    const recent = session._samples.filter((s) => now - s.t <= 4000);
    session._samples = recent;
    if (recent.length < 2) {
      const elapsedSec = Math.max(0.5, (now - session.startedAtMs) / 1000);
      return Math.round((session.bytesSent * 8) / (elapsedSec * 1000));
    }
    const spanSec = Math.max(0.25, (recent[recent.length - 1].t - recent[0].t) / 1000);
    const bytes = recent.slice(1).reduce((sum, s) => sum + s.b, 0);
    return Math.round((bytes * 8) / (spanSec * 1000));
  }

  function recordChunkSample(session, byteLength) {
    session.bytesSent += byteLength;
    const now = Date.now();
    const last = session._samples[session._samples.length - 1];
    if (last && now - last.t < 400) {
      last.b += byteLength;
      last.t = now;
    } else {
      session._samples.push({ t: now, b: byteLength });
      if (session._samples.length > 16) session._samples.shift();
    }
  }

  function attachViewerToHub(hub, req, res) {
    if (hub.closed || res.closed || res.destroyed || res.writableEnded) return;
    totalMultiplexedSaves += 1;
    res.status(hub.statusCode);
    for (const [k, v] of Object.entries(hub.responseHeaders)) {
      if (v) res.setHeader(k, v);
    }
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Relay-Multiplexed', '1');

    const viewer = {
      res,
      client: detectClientName(req.headers['user-agent']),
      joinedAt: Date.now()
    };
    hub.viewers.add(viewer);
    hub.session.viewers = hub.viewers.size;
    hub.session.multiplexed = hub.viewers.size > 1;
    hub.session.clients = [...new Set([...hub.viewers].map((v) => v.client))];

    // Replay recent ring buffer so new viewer locks onto video frame faster
    for (const chunk of hub.ringBuffer) {
      if (!res.writableEnded && !res.destroyed) {
        res.write(chunk);
      }
    }

    const detach = () => {
      if (!hub.viewers.delete(viewer)) return;
      hub.session.viewers = hub.viewers.size;
      hub.session.multiplexed = hub.viewers.size > 1;
      hub.session.clients = [...new Set([...hub.viewers].map((v) => v.client))];
      if (hub.viewers.size === 0) {
        hub.close();
      }
    };
    res.on('close', detach);
    res.on('error', detach);
  }

  async function executeRelay(req, res, candidates, { isSegment = false, channelName = null, loopbackOnly = false } = {}) {
    if (!Array.isArray(candidates) || candidates.length === 0) {
      res.status(404).end('stream unavailable');
      return;
    }

    const primaryUrl = String(candidates[0]?.url || '');
    const isHlsPlaylistUrl = /\.m3u8(\?|$)/i.test(primaryUrl);
    const multiplexEligible =
      !isSegment &&
      !isHlsPlaylistUrl &&
      req.method === 'GET' &&
      !req.headers.range &&
      config.relayMultiplex !== false &&
      candidates[0]?.sourceId != null;

    // Dispatcharr-style Stream Multiplexing: reuse live upstream hub (or coalesce concurrent join)
    const hubKey = multiplexEligible ? `src:${candidates[0].sourceId}:${primaryUrl}` : null;
    if (hubKey) {
      const existingHub = multiplexHubs.get(hubKey);
      if (existingHub && !existingHub.closed) {
        attachViewerToHub(existingHub, req, res);
        return;
      }
      const pending = pendingHubs.get(hubKey);
      if (pending) {
        const joinedHub = await pending.catch(() => null);
        if (joinedHub && !joinedHub.closed && !res.closed && !res.destroyed) {
          attachViewerToHub(joinedHub, req, res);
          return;
        }
        if (res.closed || res.destroyed) return;
      }
    }

    const maxConcurrent = getMaxConcurrent();
    const cap = isSegment ? maxConcurrent * 2 : maxConcurrent;
    if (activeUpstreamConnections >= cap) {
      res.setHeader('Retry-After', '5');
      res.status(503).end('relay connection limit reached');
      return;
    }

    let resolvePendingHub = null;
    if (hubKey && !pendingHubs.has(hubKey)) {
      pendingHubs.set(
        hubKey,
        new Promise((resolve) => {
          resolvePendingHub = resolve;
        })
      );
    }
    const settlePendingHub = (hubOrNull) => {
      if (resolvePendingHub) {
        const fn = resolvePendingHub;
        resolvePendingHub = null;
        if (hubKey) pendingHubs.delete(hubKey);
        fn(hubOrNull);
      }
    };

    activeUpstreamConnections += 1;
    let released = false;
    const releaseSlot = () => {
      if (!released) {
        released = true;
        activeUpstreamConnections = Math.max(0, activeUpstreamConnections - 1);
      }
    };

    const abortController = new AbortController();
    const onEarlyClientClose = () => {
      if (!res.writableEnded) {
        abortController.abort(new Error('CLIENT_DISCONNECTED'));
      }
    };
    res.on('close', onEarlyClientClose);

    let upstream = null;
    let chosenCandidate = null;
    let lastErr = null;
    let failoverCount = 0;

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
          failoverCount += 1;
          if (!isSegment && candidate.sourceId) {
            repo?.recordPlaybackEvent?.(candidate.sourceId, { ok: false, failedOver: true, error: lastErr.message });
          }
          continue;
        }

        upstream = attempt;
        chosenCandidate = candidate;
        break;
      } catch (err) {
        lastErr = err;
        failoverCount += 1;
        if (!isSegment && candidate.sourceId && !abortController.signal.aborted) {
          repo?.recordPlaybackEvent?.(candidate.sourceId, { ok: false, failedOver: true, error: err.message });
        }
        if (abortController.signal.aborted) break;
      }
    }

    if (!upstream) {
      settlePendingHub(null);
      res.off('close', onEarlyClientClose);
      releaseSlot();
      if (!res.headersSent) {
        res.status(502).end(`upstream error: ${lastErr?.code || lastErr?.message || 'failed'}`);
      }
      return;
    }

    const ct = String(upstream.headers['content-type'] || '');
    const isHls = ct.toLowerCase().includes('mpegurl') || /\.m3u8(\?|$)/i.test(upstream.finalUrl);

    if (isHls && upstream.statusCode >= 200 && upstream.statusCode < 300 && req.method !== 'HEAD') {
      settlePendingHub(null);
      try {
        const chunks = [];
        let total = 0;
        for await (const chunk of upstream.body) {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          if (total + buf.length > 2 * 1024 * 1024) {
            upstream.body.on('error', () => {});
            upstream.body.destroy();
            break;
          }
          total += buf.length;
          chunks.push(buf);
        }
        if (!isSegment && chosenCandidate?.sourceId) {
          repo?.recordPlaybackEvent?.(chosenCandidate.sourceId, { ok: true, bytes: total });
        }
        const relayBase = resolveRelayBaseUrl(req, config);
        const signSeg = signer && (loopbackOnly || config.relayProxyHlsSegments !== false)
          ? (absUrl) => {
              const segToken = signer.sign({
                k: 'seg',
                u: absUrl,
                sid: chosenCandidate?.sourceId || null,
                ...(loopbackOnly ? { lb: 1 } : {}),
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
        res.off('close', onEarlyClientClose);
        releaseSlot();
      }
      return;
    }

    if (req.method === 'HEAD') {
      settlePendingHub(null);
      res.status(upstream.statusCode);
      for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
        if (upstream.headers[h]) res.setHeader(h, upstream.headers[h]);
      }
      res.setHeader('Cache-Control', 'no-store');
      upstream.body.on('error', () => {});
      upstream.body.destroy();
      res.end();
      res.off('close', onEarlyClientClose);
      releaseSlot();
      return;
    }

    const responseHeaders = {};
    for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
      if (upstream.headers[h]) responseHeaders[h] = upstream.headers[h];
    }

    const isContinuousLive =
      multiplexEligible &&
      upstream.statusCode >= 200 &&
      upstream.statusCode < 300 &&
      !upstream.headers['content-length'];

    const sessionId = `s_${nextSessionSeq++}`;
    const resolvedName =
      channelName ||
      (chosenCandidate?.sourceId ? repo?.getSourceById?.(chosenCandidate.sourceId)?.raw_name : null) ||
      safeHostFromUrl(upstream.finalUrl);

    const session = {
      id: sessionId,
      sourceId: chosenCandidate?.sourceId || null,
      channelName: resolvedName,
      host: safeHostFromUrl(upstream.finalUrl),
      clients: [detectClientName(req.headers['user-agent'])],
      viewers: 1,
      multiplexed: false,
      failovers: failoverCount,
      startedAtMs: Date.now(),
      startedAt: new Date().toISOString(),
      bytesSent: 0,
      _samples: [],
      _kill: null
    };

    if (!isSegment) {
      activeSessions.set(sessionId, session);
    }

    if (isContinuousLive) {
      // Remove the single-client early-close handler; the hub manages lifecycle by viewer count
      res.off('close', onEarlyClientClose);
      const RING_MAX_BYTES = 192 * 1024;
      let ringBytes = 0;

      const hub = {
        key: hubKey,
        statusCode: upstream.statusCode,
        responseHeaders,
        viewers: new Set(),
        ringBuffer: [],
        session,
        closed: false,
        close(hadError = false) {
          if (this.closed) return;
          this.closed = true;
          if (multiplexHubs.get(hubKey) === this) multiplexHubs.delete(hubKey);
          activeSessions.delete(sessionId);
          abortController.abort(new Error('HUB_CLOSED'));
          if (!upstream.body.destroyed) upstream.body.destroy();
          for (const v of this.viewers) {
            if (!v.res.writableEnded) v.res.end();
          }
          this.viewers.clear();
          if (chosenCandidate?.sourceId) {
            if (hadError) {
              repo?.recordPlaybackEvent?.(chosenCandidate.sourceId, { ok: false, bytes: session.bytesSent, error: 'upstream error' });
            } else if (session.bytesSent > 0) {
              repo?.recordPlaybackEvent?.(chosenCandidate.sourceId, { ok: true, bytes: session.bytesSent });
            }
          }
          releaseSlot();
        }
      };

      session._kill = () => hub.close(true);
      multiplexHubs.set(hubKey, hub);
      settlePendingHub(hub);

      // Guard if the initiating client already disconnected while awaiting upstream
      if (res.closed || res.destroyed || res.writableEnded) {
        if (hub.viewers.size === 0) hub.close(false);
        return;
      }

      // Attach first viewer
      res.status(hub.statusCode);
      for (const [k, v] of Object.entries(hub.responseHeaders)) {
        if (v) res.setHeader(k, v);
      }
      res.setHeader('Cache-Control', 'no-store');
      const firstViewer = { res, client: detectClientName(req.headers['user-agent']), joinedAt: Date.now() };
      hub.viewers.add(firstViewer);

      const detachFirst = () => {
        if (!hub.viewers.delete(firstViewer)) return;
        session.viewers = hub.viewers.size;
        session.multiplexed = hub.viewers.size > 1;
        session.clients = [...new Set([...hub.viewers].map((v) => v.client))];
        if (hub.viewers.size === 0) hub.close(false);
      };
      res.on('close', detachFirst);
      res.on('error', detachFirst);

      upstream.body.on('data', (chunk) => {
        if (hub.closed) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        recordChunkSample(session, buf.length);

        hub.ringBuffer.push(buf);
        ringBytes += buf.length;
        while (ringBytes > RING_MAX_BYTES && hub.ringBuffer.length > 1) {
          ringBytes -= hub.ringBuffer.shift().length;
        }

        for (const v of hub.viewers) {
          if (v.res.writableEnded || v.res.destroyed) continue;
          // Drop slow consumer buffers safely if writableLength exceeds 4MB
          if (v.res.writableLength > 4 * 1024 * 1024) continue;
          v.res.write(buf);
        }
      });

      upstream.body.on('end', () => hub.close(false));
      upstream.body.on('error', () => hub.close(true));
      return;
    }

    settlePendingHub(null);
    res.off('close', onEarlyClientClose);

    // Standard single-client streaming path (VOD / Range / Segments / Finite responses)
    res.status(upstream.statusCode);
    for (const [k, v] of Object.entries(responseHeaders)) {
      if (v) res.setHeader(k, v);
    }
    res.setHeader('Cache-Control', 'no-store');

    let finished = false;
    const finishSingle = (hadError = false) => {
      if (finished) return;
      finished = true;
      activeSessions.delete(sessionId);
      if (!isSegment && chosenCandidate?.sourceId) {
        repo?.recordPlaybackEvent?.(chosenCandidate.sourceId, {
          ok: !hadError,
          bytes: session.bytesSent,
          error: hadError ? 'stream error' : null
        });
      }
      releaseSlot();
    };

    session._kill = () => {
      abortController.abort(new Error('KILLED_BY_ADMIN'));
      if (!upstream.body.destroyed) upstream.body.destroy();
      if (!res.writableEnded) res.destroy();
      finishSingle(true);
    };

    upstream.body.on('data', (chunk) => {
      recordChunkSample(session, chunk.length);
    });
    upstream.body.on('error', () => {
      finishSingle(true);
      if (!res.writableEnded) res.destroy();
    });
    res.on('finish', () => finishSingle(false));
    res.on('close', () => {
      if (!upstream.body.destroyed) upstream.body.destroy();
      finishSingle(false);
    });
    upstream.body.pipe(res);
  }

  executeRelay.getTelemetry = () => {
    const sessions = [...activeSessions.values()].map((s) => {
      const bitrateKbps = computeBitrateKbps(s);
      return {
        id: s.id,
        sourceId: s.sourceId,
        channelName: s.channelName,
        host: s.host,
        clients: s.clients,
        viewers: s.viewers,
        multiplexed: s.multiplexed,
        failovers: s.failovers,
        startedAt: s.startedAt,
        durationSec: Math.max(0, Math.floor((Date.now() - s.startedAtMs) / 1000)),
        bytesSent: s.bytesSent,
        bitrateKbps
      };
    });
    const totalBitrateKbps = sessions.reduce((sum, s) => sum + s.bitrateKbps, 0);
    const totalViewers = sessions.reduce((sum, s) => sum + s.viewers, 0);
    return {
      activeUpstream: activeUpstreamConnections,
      maxConcurrent: getMaxConcurrent(),
      totalViewers,
      totalBitrateKbps,
      multiplexedSaves: totalMultiplexedSaves,
      sessions
    };
  };

  executeRelay.killSession = (sessionId) => {
    const s = activeSessions.get(sessionId);
    if (!s || typeof s._kill !== 'function') return false;
    s._kill();
    return true;
  };

  return executeRelay;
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
  const relayFn = executeRelay || createRelayExecutor({ config, signer, repo });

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
    const fromLoopback = isLoopbackAddress(req.socket?.remoteAddress || '');
    const isInternalLoopbackSeg = Boolean(payload && payload.k === 'seg' && payload.lb === 1 && fromLoopback);
    if (!config.enableStreamRelay && !isInternalLoopbackSeg) {
      res.status(404).end('relay disabled');
      return;
    }
    if (!payload || (payload.lb === 1 && !fromLoopback)) {
      res.status(403).end('invalid relay token');
      return;
    }

    const candidates = resolveCandidates(payload, { repo, vod });
    await relayFn(req, res, candidates, {
      isSegment: payload.k === 'seg',
      loopbackOnly: payload.lb === 1
    });
  });

  return router;
}
