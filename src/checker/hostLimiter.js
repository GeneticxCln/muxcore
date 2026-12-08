function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Enforces per-host concurrency caps (separate for HTTP vs Stage 4 playback),
 * inter-probe spacing, exponential backoff on 429/503/ECONNRESET, and host telemetry.
 */
export class HostLimiter {
  constructor(config) {
    this.httpPerHost = config.httpPerHost ?? 2;
    this.playbackPerHost = config.playbackPerHost ?? 1;
    this.spacingMs = config.hostProbeSpacingMs ?? 500;

    this.activeHttp = new Map();
    this.activePlayback = new Map();
    this.waitersHttp = new Map();
    this.waitersPlayback = new Map();
    this.lastPlaybackAt = new Map();
    this.backoffState = new Map(); // hostname -> { untilMs, failures }
    this.statsDelta = new Map();   // hostname -> telemetry object
  }

  _ensureStat(hostname) {
    let s = this.statsDelta.get(hostname);
    if (!s) {
      s = {
        hostname,
        totalRequests: 0,
        successCount: 0,
        timeouts: 0,
        rateLimited429: 0,
        connResets: 0,
        ssrfBlocked: 0,
        latencySum: 0,
        latencyCount: 0,
        backoffUntil: null
      };
      this.statsDelta.set(hostname, s);
    }
    return s;
  }

  async _acquireSlot(map, waitersMap, hostname, cap) {
    while ((map.get(hostname) || 0) >= cap) {
      await new Promise((resolve) => {
        const list = waitersMap.get(hostname) || [];
        list.push(resolve);
        waitersMap.set(hostname, list);
      });
    }
    map.set(hostname, (map.get(hostname) || 0) + 1);
  }

  _releaseSlot(map, waitersMap, hostname) {
    const next = Math.max(0, (map.get(hostname) || 1) - 1);
    if (next === 0) map.delete(hostname);
    else map.set(hostname, next);

    const list = waitersMap.get(hostname);
    if (list && list.length > 0) {
      const wake = list.shift();
      if (list.length === 0) waitersMap.delete(hostname);
      wake();
    }
  }

  async _waitBackoff(hostname) {
    const state = this.backoffState.get(hostname);
    if (!state) return;
    const waitMs = state.untilMs - Date.now();
    if (waitMs > 0) {
      await sleep(Math.min(waitMs, 30000));
    }
  }

  async withHttpSlot(hostname, fn) {
    const key = String(hostname || 'unknown').toLowerCase();
    await this._acquireSlot(this.activeHttp, this.waitersHttp, key, this.httpPerHost);
    try {
      await this._waitBackoff(key);
      return await fn();
    } finally {
      this._releaseSlot(this.activeHttp, this.waitersHttp, key);
    }
  }

  async withPlaybackSlot(hostname, fn) {
    const key = String(hostname || 'unknown').toLowerCase();
    await this._acquireSlot(this.activePlayback, this.waitersPlayback, key, this.playbackPerHost);
    try {
      await this._waitBackoff(key);
      if (this.spacingMs > 0) {
        // Reserve next slot timestamp synchronously so concurrent slots on the same host
        // (when playbackPerHost > 1) are still cleanly spaced by spacingMs.
        const now = Date.now();
        const last = this.lastPlaybackAt.get(key) || 0;
        const scheduledAt = Math.max(now, last + this.spacingMs);
        this.lastPlaybackAt.set(key, scheduledAt);
        if (scheduledAt > now) {
          await sleep(scheduledAt - now);
        }
      } else {
        this.lastPlaybackAt.set(key, Date.now());
      }
      return await fn();
    } finally {
      this._releaseSlot(this.activePlayback, this.waitersPlayback, key);
    }
  }

  recordOutcome(hostname, { ok = false, statusCode = null, latencyMs = null, errorCode = null } = {}) {
    const key = String(hostname || 'unknown').toLowerCase();
    const s = this._ensureStat(key);
    s.totalRequests += 1;

    if (ok) {
      s.successCount += 1;
      if (Number.isFinite(latencyMs)) {
        s.latencySum += latencyMs;
        s.latencyCount += 1;
      }
      this.backoffState.delete(key);
      return;
    }

    if (errorCode === 'SSRF_BLOCKED_IP' || errorCode === 'SSRF_BLOCKED_SCHEME') {
      s.ssrfBlocked += 1;
      return;
    }

    if (
      errorCode === 'HTTP_TIMEOUT' ||
      errorCode === 'UND_ERR_CONNECT_TIMEOUT' ||
      errorCode === 'UND_ERR_HEADERS_TIMEOUT' ||
      errorCode === 'UND_ERR_BODY_TIMEOUT'
    ) {
      s.timeouts += 1;
    }

    const isRateLimit = statusCode === 429 || statusCode === 503;
    const isReset = errorCode === 'ECONNRESET' || errorCode === 'UND_ERR_SOCKET';

    if (isRateLimit) s.rateLimited429 += 1;
    if (isReset) s.connResets += 1;

    if (isRateLimit || isReset) {
      const prev = this.backoffState.get(key) || { untilMs: 0, failures: 0 };
      const failures = prev.failures + 1;
      const backoffMs = Math.min(30000, 1000 * Math.pow(2, failures));
      const untilMs = Date.now() + backoffMs;
      this.backoffState.set(key, { untilMs, failures });
      s.backoffUntil = new Date(untilMs).toISOString();
    }
  }

  drainStats() {
    const out = [];
    for (const s of this.statsDelta.values()) {
      out.push({
        hostname: s.hostname,
        totalRequests: s.totalRequests,
        successCount: s.successCount,
        timeouts: s.timeouts,
        rateLimited429: s.rateLimited429,
        connResets: s.connResets,
        ssrfBlocked: s.ssrfBlocked,
        avgLatencyMs: s.latencyCount > 0 ? Math.round(s.latencySum / s.latencyCount) : null,
        backoffUntil: s.backoffUntil
      });
    }
    this.statsDelta.clear();
    // Prune expired backoff & stale playback spacing entries so Maps stay bounded over long uptimes
    const now = Date.now();
    for (const [host, state] of this.backoffState.entries()) {
      if (state.untilMs <= now) this.backoffState.delete(host);
    }
    const staleThreshold = Math.max(60000, this.spacingMs * 10);
    for (const [host, ts] of this.lastPlaybackAt.entries()) {
      if (now - ts > staleThreshold) this.lastPlaybackAt.delete(host);
    }
    return out;
  }
}
