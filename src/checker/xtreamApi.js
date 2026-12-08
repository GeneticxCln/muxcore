import { safeHttpRequest } from '../security/ssrf.js';
import { readBoundedBody } from './httpStages.js';

/**
 * Xtream portals expose an M3U playlist at get.php and a JSON API at
 * player_api.php. Only URLs carrying credentials are eligible for the
 * optional JSON path; everything else keeps the existing probe/expansion flow.
 */
export function isXtreamApiSourceUrl(urlStr) {
  try {
    const u = new URL(urlStr);
    const pathname = u.pathname.toLowerCase();
    if (!pathname.includes('get.php') && !pathname.includes('player_api.php')) return false;
    return Boolean(u.searchParams.get('username') && u.searchParams.get('password'));
  } catch {
    return false;
  }
}

export function buildXtreamApiUrl(sourceUrl, action) {
  const u = new URL(sourceUrl);
  u.pathname = u.pathname.replace(/[^/]*$/, 'player_api.php');
  u.searchParams.delete('type');
  u.searchParams.delete('output');
  u.searchParams.set('action', action);
  return u;
}

export function buildXtreamStreamUrl(sourceUrl, stream, { preferHls = false } = {}) {
  const u = new URL(sourceUrl);
  const direct = String(stream?.direct_source || '').trim();
  if (direct) {
    try {
      const resolved = new URL(direct, `${u.origin}/`);
      if (resolved.protocol === 'http:' || resolved.protocol === 'https:') return resolved.toString();
    } catch {
      // Fall through to the standard Xtream live-stream path.
    }
  }

  const username = u.searchParams.get('username') || '';
  const password = u.searchParams.get('password') || '';
  const streamId = String(stream?.stream_id ?? '').trim();
  if (!username || !password || !streamId || streamId === '0') return null;

  const output = (u.searchParams.get('output') || '').toLowerCase();
  const extension = output.includes('m3u8')
    ? 'm3u8'
    : output.includes('ts')
      ? 'ts'
      : preferHls
        ? 'm3u8'
        : 'ts';
  return `${u.origin}/live/${encodeURIComponent(username)}/${encodeURIComponent(password)}/${encodeURIComponent(streamId)}.${extension}`;
}

async function fetchJson(url, { headers, config, hostLimiter, hostname, ssrfOptions }) {
  const started = Date.now();
  let response;
  try {
    response = await hostLimiter.withHttpSlot(hostname, () =>
      safeHttpRequest(url.toString(), { headers, timeoutMs: config.httpTimeoutMs }, ssrfOptions)
    );
  } catch (err) {
    hostLimiter.recordOutcome(hostname, { ok: false, errorCode: err.code || err.message });
    throw err;
  }

  const latencyMs = Date.now() - started;
  if (response.statusCode < 200 || response.statusCode >= 300) {
    response.body.on('error', () => {});
    response.body.destroy();
    hostLimiter.recordOutcome(hostname, { ok: false, statusCode: response.statusCode });
    throw new Error(`Xtream API returned HTTP ${response.statusCode}`);
  }

  let readResult;
  const maxBytes = Math.max(config.remoteM3uMaxBytes || 0, config.xtreamApiMaxBytes || 16 * 1024 * 1024);
  try {
    readResult = await readBoundedBody(response.body, {
      maxBytes,
      timeoutMs: config.httpTimeoutMs
    });
  } catch (err) {
    hostLimiter.recordOutcome(hostname, { ok: false, errorCode: err.code || 'BODY_READ_ERROR' });
    throw err;
  }

  if (readResult.truncated || readResult.timedOut || readResult.errored) {
    hostLimiter.recordOutcome(hostname, {
      ok: false,
      errorCode: readResult.timedOut ? 'HTTP_TIMEOUT' : 'XTREAM_RESPONSE_TRUNCATED'
    });
    throw new Error('Xtream API response exceeded byte or time limit');
  }

  hostLimiter.recordOutcome(hostname, { ok: true, statusCode: response.statusCode, latencyMs });

  const text = readResult.buffer.toString('utf8').replace(/^\uFEFF/, '');
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error('Xtream API returned invalid JSON');
  }

  return {
    json,
    truncated: false
  };
}

/**
 * Fetch live channels (and category names when available) from Xtream's JSON API.
 * Returns at most `maxEntries` normalized entries; `total` is the number of
 * unique live streams seen so the caller can flag a capped expansion.
 */
export async function fetchXtreamLiveEntries(
  source,
  config,
  hostLimiter,
  ssrfOptions = {},
  { maxEntries = Infinity } = {}
) {
  const liveUrl = buildXtreamApiUrl(source.url, 'get_live_streams');
  const categoriesUrl = buildXtreamApiUrl(source.url, 'get_live_categories');
  const hostname = liveUrl.hostname.toLowerCase();
  const headers = {
    'User-Agent': config.defaultUserAgent,
    Accept: 'application/json',
    ...(source.headers || {})
  };
  const effectiveSsrfOptions = {
    allowPrivateHosts: config.allowPrivateHosts,
    trustedPrivateCidrs: config.trustedPrivateCidrs,
    maxRedirects: config.maxRedirects,
    ...ssrfOptions
  };

  const [liveResult, categoriesResult] = await Promise.allSettled([
    fetchJson(liveUrl, { headers, config, hostLimiter, hostname, ssrfOptions: effectiveSsrfOptions }),
    fetchJson(categoriesUrl, { headers, config, hostLimiter, hostname, ssrfOptions: effectiveSsrfOptions })
  ]);

  if (liveResult.status !== 'fulfilled' || !Array.isArray(liveResult.value.json)) {
    return { entries: [], total: 0, truncated: false, error: 'Xtream API live-stream payload was not an array' };
  }

  const categoryNames = new Map();
  if (categoriesResult.status === 'fulfilled' && Array.isArray(categoriesResult.value.json)) {
    for (const category of categoriesResult.value.json) {
      const id = String(category?.category_id ?? '').trim();
      const name = String(category?.category_name ?? '').trim();
      if (id && name) categoryNames.set(id, name);
    }
  }

  const entries = [];
  const seenUrls = new Set();
  let total = 0;

  for (const stream of liveResult.value.json) {
    if (!stream || typeof stream !== 'object') continue;
    const streamId = String(stream.stream_id ?? '').trim();
    if (!streamId || streamId === '0') continue;

    const url = buildXtreamStreamUrl(source.url, stream, { preferHls: Boolean(config?.xtreamPreferHls) });
    if (!url || seenUrls.has(url)) continue;
    seenUrls.add(url);
    total += 1;
    if (entries.length >= maxEntries) continue;

    const rawName = String(stream.name ?? '').trim() || `Xtream ${streamId}`;
    const categoryId = String(stream.category_id ?? '').trim();
    const epgId = String(stream.epg_channel_id ?? '').trim();
    const logo = String(stream.stream_icon ?? '').trim();

    entries.push({
      url,
      sourceFile: source.url,
      rawName,
      rawGroup: categoryNames.get(categoryId) || 'Xtream',
      rawTvgId: epgId && epgId !== '0' ? epgId : null,
      rawTvgName: rawName,
      rawLogo: logo || null,
      headers: source.headers || null
    });
  }

  return {
    entries,
    total,
    truncated: Boolean(liveResult.value.truncated),
    error: null
  };
}
