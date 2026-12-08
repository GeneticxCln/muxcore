import { safeHttpRequest } from '../security/ssrf.js';
import { readBoundedBody } from './httpStages.js';

const EPG_TTL_MS = 5 * 60 * 1000;
const EPG_MAX_ENTRIES = 500;

/**
 * Extracts Xtream live stream credentials and stream ID from standard `/live/<user>/<pass>/<id>.<ext>` URLs.
 */
export function parseXtreamLiveUrl(urlStr) {
  try {
    const u = new URL(urlStr);
    const match = u.pathname.match(/^\/live\/([^/]+)\/([^/]+)\/(\d+)\.(ts|m3u8)$/i);
    if (!match) return null;
    return {
      origin: u.origin,
      username: decodeURIComponent(match[1]),
      password: decodeURIComponent(match[2]),
      streamId: match[3],
      extension: match[4].toLowerCase()
    };
  } catch {
    return null;
  }
}

/**
 * Builds the sibling HLS (.m3u8) URL for an Xtream live `.ts` URL, or null if not applicable.
 */
export function buildXtreamHlsSiblingUrl(urlStr) {
  const parsed = parseXtreamLiveUrl(urlStr);
  if (!parsed || parsed.extension !== 'ts') return null;
  return `${parsed.origin}/live/${encodeURIComponent(parsed.username)}/${encodeURIComponent(parsed.password)}/${parsed.streamId}.m3u8`;
}

function decodeBase64Field(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    const decoded = Buffer.from(raw, 'base64').toString('utf8').trim();
    // Guard against non-base64 plain text being mangled
    if (decoded && !/\uFFFD/.test(decoded)) return decoded;
  } catch {
    // Fall back to raw
  }
  return raw;
}

function formatIso(unixSec) {
  const n = Number(unixSec);
  if (!Number.isFinite(n) || n <= 0) return null;
  try {
    return new Date(n * 1000).toISOString();
  } catch {
    return null;
  }
}

function formatHm(unixSec) {
  const n = Number(unixSec);
  if (!Number.isFinite(n) || n <= 0) return null;
  const d = new Date(n * 1000);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

/**
 * Lightweight, SSRF-safe, bounded-cache Xtream short EPG fetcher ("Now" / "Next").
 */
export class EpgService {
  constructor(config) {
    this.config = config;
    this.cache = new Map();
  }

  async getChannelEpg(sources) {
    if (!this.config?.enableEpg || !Array.isArray(sources) || sources.length === 0) {
      return null;
    }

    let target = null;
    for (const s of sources) {
      const parsed = parseXtreamLiveUrl(s.url);
      if (parsed) {
        target = parsed;
        break;
      }
    }
    if (!target) return null;

    const cacheKey = `${target.origin}:${target.streamId}`;
    const now = Date.now();
    const cached = this.cache.get(cacheKey);
    if (cached && now - cached.at < EPG_TTL_MS) {
      return cached.epg;
    }

    const apiUrl = new URL(`${target.origin}/player_api.php`);
    apiUrl.searchParams.set('username', target.username);
    apiUrl.searchParams.set('password', target.password);
    apiUrl.searchParams.set('action', 'get_short_epg');
    apiUrl.searchParams.set('stream_id', target.streamId);
    apiUrl.searchParams.set('limit', '2');

    let epg = null;
    try {
      const res = await safeHttpRequest(
        apiUrl.toString(),
        {
          headers: {
            'user-agent': this.config.defaultUserAgent,
            accept: 'application/json'
          },
          timeoutMs: 2000
        },
        {
          allowPrivateHosts: this.config.allowPrivateHosts,
          trustedPrivateCidrs: this.config.trustedPrivateCidrs,
          maxRedirects: this.config.maxRedirects
        }
      );

      if (res.statusCode >= 200 && res.statusCode < 300) {
        const read = await readBoundedBody(res.body, { maxBytes: 128 * 1024, timeoutMs: 2000 });
        const json = JSON.parse(read.buffer.toString('utf8').replace(/^\uFEFF/, ''));
        const listings = Array.isArray(json?.epg_listings) ? json.epg_listings : [];
        const normalized = listings
          .map((item) => {
            const title = decodeBase64Field(item?.title);
            if (!title) return null;
            return {
              title,
              description: decodeBase64Field(item?.description) || null,
              start: formatHm(item?.start_timestamp),
              end: formatHm(item?.stop_timestamp),
              startIso: formatIso(item?.start_timestamp),
              endIso: formatIso(item?.stop_timestamp)
            };
          })
          .filter(Boolean);

        if (normalized.length > 0) {
          epg = {
            now: normalized[0],
            next: normalized[1] || null
          };
        }
      } else {
        res.body.on('error', () => {});
        res.body.destroy();
      }
    } catch {
      // EPG is best-effort and must never fail channel metadata
    }

    if (this.cache.size >= EPG_MAX_ENTRIES) {
      for (const [k, v] of this.cache.entries()) {
        if (now - v.at >= EPG_TTL_MS) this.cache.delete(k);
      }
      while (this.cache.size >= EPG_MAX_ENTRIES) {
        const oldest = this.cache.keys().next().value;
        if (oldest === undefined) break;
        this.cache.delete(oldest);
      }
    }
    this.cache.set(cacheKey, { at: now, epg });
    return epg;
  }
}
