import crypto from 'node:crypto';
import { safeHttpRequest } from '../security/ssrf.js';
import { readBoundedBody } from '../checker/httpStages.js';

const ADULT_RE = /(?:^|[^a-z])(?:xxx|adult(?:s|os)?|porn(?:o)?|er[oó]tic[oa]s?|sex(?:o)?|18\+|brazzers|onlyfans|playboy|hustler|hentai)(?:[^a-z]|$)/i;

export function isAdultLabel(...labels) {
  return labels.some((label) => ADULT_RE.test(String(label || '')));
}

export function stablePortalId(portalUrl) {
  return crypto.createHash('sha1').update(String(portalUrl)).digest('hex').slice(0, 12);
}

function cleanId(value) {
  return String(value ?? '').trim().replace(/[^a-zA-Z0-9_-]/g, '');
}

function safeExtension(value, fallback = 'mp4') {
  const ext = String(value ?? '').trim().toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8);
  return ext || fallback;
}

function absoluteUrl(value, baseUrl) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  try {
    const resolved = new URL(raw, baseUrl);
    return resolved.protocol === 'http:' || resolved.protocol === 'https:' ? resolved.toString() : null;
  } catch {
    return null;
  }
}

function parseYear(...values) {
  for (const value of values) {
    if (value === null || value === undefined || value === '') continue;
    const match = String(value).match(/(?:19|20)\d{2}/);
    if (match) return Number.parseInt(match[0], 10);
  }
  return null;
}

function parseRating(rating10, rating5) {
  const ten = Number.parseFloat(String(rating10 ?? '').trim());
  if (Number.isFinite(ten) && ten > 0) {
    return Math.min(10, Math.round(ten * 10) / 10);
  }
  const five = Number.parseFloat(String(rating5 ?? '').trim());
  if (Number.isFinite(five) && five > 0) {
    return Math.min(10, Math.round(five * 2 * 10) / 10);
  }
  return null;
}

export function buildXtreamActionUrl(portalUrl, action, extraParams = {}) {
  const u = new URL(portalUrl);
  u.pathname = u.pathname.replace(/[^/]*$/, 'player_api.php');
  u.searchParams.delete('type');
  u.searchParams.delete('output');
  u.searchParams.set('action', action);
  for (const [key, value] of Object.entries(extraParams)) {
    if (value !== undefined && value !== null && value !== '') u.searchParams.set(key, String(value));
  }
  return u;
}

export function buildMovieStreamUrl(portalUrl, movie) {
  const u = new URL(portalUrl);
  const direct = absoluteUrl(movie?.direct_source, `${u.origin}/`);
  if (direct) return direct;

  const username = u.searchParams.get('username') || '';
  const password = u.searchParams.get('password') || '';
  const streamId = cleanId(movie?.stream_id ?? movie?.id);
  if (!username || !password || !streamId) return null;
  const ext = safeExtension(movie?.container_extension, 'mp4');
  return `${u.origin}/movie/${encodeURIComponent(username)}/${encodeURIComponent(password)}/${encodeURIComponent(streamId)}.${ext}`;
}

export function buildSeriesEpisodeUrl(portalUrl, episodeId, extension = 'mp4') {
  const u = new URL(portalUrl);
  const username = u.searchParams.get('username') || '';
  const password = u.searchParams.get('password') || '';
  const id = cleanId(episodeId);
  if (!username || !password || !id) return null;
  const ext = safeExtension(extension, 'mp4');
  return `${u.origin}/series/${encodeURIComponent(username)}/${encodeURIComponent(password)}/${encodeURIComponent(id)}.${ext}`;
}

export function movieId(portalId, streamId) {
  return `docvod_${portalId}_${cleanId(streamId)}`;
}

export function seriesId(portalId, xtreamSeriesId) {
  return `docseries_${portalId}_${cleanId(xtreamSeriesId)}`;
}

export function episodeId(portalId, xtreamSeriesId, xtreamEpisodeId, extension = 'mp4') {
  return `docsep_${portalId}:${cleanId(xtreamSeriesId)}:${cleanId(xtreamEpisodeId)}:${safeExtension(extension)}`;
}

export function parseEpisodeId(id) {
  const raw = String(id || '');
  // Unambiguous colon-delimited format (handles underscores inside series/episode IDs)
  const colonMatch = raw.match(/^docsep_([a-f0-9]{12}):([a-zA-Z0-9_-]+):([a-zA-Z0-9_-]+):([a-zA-Z0-9]{1,8})$/);
  if (colonMatch) {
    return { portalId: colonMatch[1], seriesId: colonMatch[2], episodeId: colonMatch[3], extension: colonMatch[4] };
  }
  // Legacy underscore-delimited format for backwards compatibility with saved Stremio links
  const legacyMatch = raw.match(/^docsep_([a-f0-9]{12})_([a-zA-Z0-9-]+)_([a-zA-Z0-9-]+)_([a-zA-Z0-9]{1,8})$/);
  if (!legacyMatch) return null;
  return { portalId: legacyMatch[1], seriesId: legacyMatch[2], episodeId: legacyMatch[3], extension: legacyMatch[4] };
}

export function parsePortalUrls(text) {
  const portals = [];
  const seen = new Set();
  for (const line of String(text || '').split(/\r?\n/)) {
    const raw = line.trim();
    if (!/^https?:\/\//i.test(raw)) continue;
    try {
      const u = new URL(raw);
      if (!/get\.php|player_api\.php/i.test(u.pathname)) continue;
      const username = u.searchParams.get('username') || '';
      const password = u.searchParams.get('password') || '';
      if (!username || !password) continue;
      u.pathname = u.pathname.replace(/[^/]*$/, 'player_api.php');
      u.searchParams.delete('type');
      u.searchParams.delete('output');
      const key = `${u.origin}|${username}|${password}`;
      if (seen.has(key)) continue;
      seen.add(key);
      portals.push({ id: stablePortalId(u.toString()), url: u.toString(), host: u.host });
    } catch {
      // Ignore malformed lines.
    }
  }
  return portals;
}

async function fetchJson(url, config) {
  let response;
  try {
    response = await safeHttpRequest(url.toString(), {
      headers: {
        accept: 'application/json',
        'user-agent': config.defaultUserAgent
      },
      timeoutMs: config.vodRequestTimeoutMs
    }, {
      allowPrivateHosts: config.allowPrivateHosts,
      trustedPrivateCidrs: config.trustedPrivateCidrs,
      maxRedirects: config.maxRedirects
    });
  } catch (err) {
    throw new Error(`request failed: ${err.code || err.name || 'network error'}`);
  }

  if (response.statusCode < 200 || response.statusCode >= 300) {
    response.body.on('error', () => {});
    response.body.destroy();
    throw new Error(`HTTP ${response.statusCode}`);
  }

  let read;
  try {
    read = await readBoundedBody(response.body, {
      maxBytes: config.vodMaxBytes,
      timeoutMs: config.vodRequestTimeoutMs
    });
  } catch (err) {
    throw new Error(`body read failed: ${err.code || err.name || 'read error'}`);
  }

  if (read.truncated || read.timedOut) {
    throw new Error('response exceeded VOD size/time limit');
  }

  try {
    return JSON.parse(read.buffer.toString('utf8').replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('invalid JSON');
  }
}

async function fetchAction(portal, action, extraParams, config) {
  try {
    const data = await fetchJson(buildXtreamActionUrl(portal.url, action, extraParams), config);
    return { data };
  } catch (err) {
    return { error: err.message };
  }
}

function categoryNameMap(categories) {
  const map = new Map();
  if (!Array.isArray(categories)) return map;
  for (const category of categories) {
    const id = String(category?.category_id ?? '').trim();
    const name = String(category?.category_name ?? '').trim();
    if (id && name) map.set(id, name);
  }
  return map;
}

function parseImdbId(...values) {
  for (const value of values) {
    const match = String(value ?? '').trim().match(/\b(tt\d{5,10})\b/i);
    if (match) return match[1].toLowerCase();
  }
  return null;
}

function parseTmdbId(...values) {
  for (const value of values) {
    const s = String(value ?? '').trim();
    if (/^\d{1,10}$/.test(s) && s !== '0') return s;
  }
  return null;
}

export function normalizeMovie(portal, stream, categories = new Map()) {
  const streamId = cleanId(stream?.stream_id ?? stream?.id);
  if (!streamId) return null;
  const streamUrl = buildMovieStreamUrl(portal.url, stream);
  if (!streamUrl) return null;

  const name = String(stream?.name ?? '').trim() || `Movie ${streamId}`;
  const categoryId = String(stream?.category_id ?? '').trim();
  const group = categories.get(categoryId) || 'Movies';
  const year = parseYear(stream?.year, stream?.releaseDate, stream?.release_date, name);
  const rating = parseRating(stream?.rating, stream?.rating_5based);
  const poster = absoluteUrl(stream?.stream_icon, `${new URL(portal.url).origin}/`);
  const description = String(stream?.plot ?? stream?.description ?? '').trim() || null;
  const imdbId = parseImdbId(stream?.imdb_id, stream?.imdb, stream?.info?.imdb_id);
  const tmdbId = parseTmdbId(stream?.tmdb, stream?.tmdb_id);

  return {
    id: movieId(portal.id, streamId),
    kind: 'movie',
    portalId: portal.id,
    name,
    group,
    poster,
    description,
    year,
    rating,
    imdbId,
    tmdbId,
    streamUrl,
    isAdult: isAdultLabel(group, name),
    added: stream?.added || null
  };
}

export function normalizeSeries(portal, series, categories = new Map()) {
  const xtreamSeriesId = cleanId(series?.series_id ?? series?.id);
  if (!xtreamSeriesId) return null;

  const name = String(series?.name ?? '').trim() || `Series ${xtreamSeriesId}`;
  const categoryId = String(series?.category_id ?? '').trim();
  const group = categories.get(categoryId) || String(series?.genre ?? '').split(',')[0].trim() || 'Series';
  const year = parseYear(series?.releaseDate, series?.release_date, series?.year, name);
  const rating = parseRating(series?.rating, series?.rating_5based);
  const poster = absoluteUrl(series?.cover, `${new URL(portal.url).origin}/`);
  const rawBackdrop = Array.isArray(series?.backdrop_path)
    ? series.backdrop_path.find((entry) => typeof entry === 'string' && entry.trim())
    : series?.backdrop_path;
  const background = absoluteUrl(rawBackdrop, `${new URL(portal.url).origin}/`);
  const description = String(series?.plot ?? series?.description ?? '').trim() || null;
  const imdbId = parseImdbId(series?.imdb_id, series?.imdb, series?.info?.imdb_id);
  const tmdbId = parseTmdbId(series?.tmdb, series?.tmdb_id);

  return {
    id: seriesId(portal.id, xtreamSeriesId),
    kind: 'series',
    portalId: portal.id,
    xtreamSeriesId,
    name,
    group,
    poster,
    background,
    description,
    year,
    rating,
    imdbId,
    tmdbId,
    genre: String(series?.genre ?? '').trim() || null,
    cast: String(series?.cast ?? '').trim() || null,
    director: String(series?.director ?? '').trim() || null,
    isAdult: isAdultLabel(group, name, series?.genre),
    added: series?.last_modified || series?.releaseDate || null
  };
}

export async function fetchPortalCatalog(portal, config) {
  const [vodCategories, seriesCategories, vodResult, seriesResult] = await Promise.all([
    fetchAction(portal, 'get_vod_categories', {}, config),
    fetchAction(portal, 'get_series_categories', {}, config),
    fetchAction(portal, 'get_vod_streams', {}, config),
    fetchAction(portal, 'get_series', {}, config)
  ]);

  const movieCategories = categoryNameMap(vodCategories.data);
  const showCategories = categoryNameMap(seriesCategories.data);
  const movies = Array.isArray(vodResult.data)
    ? vodResult.data.map((stream) => normalizeMovie(portal, stream, movieCategories)).filter(Boolean)
    : [];
  const series = Array.isArray(seriesResult.data)
    ? seriesResult.data.map((show) => normalizeSeries(portal, show, showCategories)).filter(Boolean)
    : [];

  return {
    movies,
    series,
    errors: {
      vod: vodResult.error || null,
      series: seriesResult.error || null,
      vodCategories: vodCategories.error || null,
      seriesCategories: seriesCategories.error || null
    }
  };
}

export async function fetchSeriesInfo(portal, xtreamSeriesId, config) {
  const result = await fetchAction(portal, 'get_series_info', { series_id: xtreamSeriesId }, config);
  if (!result.data || typeof result.data !== 'object') {
    throw new Error(result.error || 'series info was not an object');
  }
  return result.data;
}

/**
 * Fetches Xtream `player_api.php` (without `action`) to inspect account status,
 * expiration date, active connections, and max_connections before importing/using a portal.
 */
export async function fetchXtreamAccountInfo(portalUrl, config) {
  const u = new URL(portalUrl);
  u.pathname = u.pathname.replace(/[^/]*$/, 'player_api.php');
  u.searchParams.delete('type');
  u.searchParams.delete('output');
  u.searchParams.delete('action');

  const data = await fetchJson(u, {
    ...config,
    vodRequestTimeoutMs: Math.min(8000, config.vodRequestTimeoutMs || 8000),
    vodMaxBytes: Math.min(256 * 1024, config.vodMaxBytes || 256 * 1024)
  });

  const info = data?.user_info;
  if (!info || typeof info !== 'object') {
    return { available: false, active: true, reason: 'no user_info' };
  }

  const auth = Number(info.auth);
  const status = String(info.status || '').trim();
  const statusLower = status.toLowerCase();
  const expUnix = Number.parseInt(info.exp_date, 10);
  const expDate = Number.isFinite(expUnix) && expUnix > 0 ? new Date(expUnix * 1000).toISOString() : null;
  const expired = Number.isFinite(expUnix) && expUnix > 0 && expUnix * 1000 < Date.now();
  const activeCons = Number.parseInt(info.active_cons, 10);
  const maxConnections = Number.parseInt(info.max_connections, 10);

  const safeActiveCons = Number.isFinite(activeCons) && activeCons >= 0 ? activeCons : 0;
  const safeMaxCons = Number.isFinite(maxConnections) && maxConnections > 0 ? maxConnections : 1;
  const freeSlots = Math.max(0, safeMaxCons - safeActiveCons);

  const inactive =
    auth === 0 ||
    expired ||
    (statusLower && !['active', 'enabled'].includes(statusLower));

  let reason = null;
  if (auth === 0) reason = 'auth rejected (auth=0)';
  else if (expired) reason = `account expired (${expDate.slice(0, 10)})`;
  else if (statusLower && !['active', 'enabled'].includes(statusLower)) reason = `account status=${status}`;

  return {
    available: true,
    active: !inactive,
    status: status || 'unknown',
    expDate,
    expired,
    activeCons: safeActiveCons,
    maxConnections: safeMaxCons,
    freeSlots,
    isTrial: String(info.is_trial || '0') === '1',
    reason
  };
}

/**
 * Probes up to 2 sample movie URLs on an Xtream portal using a bounded 512 KB Range GET
 * through the SSRF-protected client to verify the portal actually serves playable media
 * (not 401/403/502/HTML/empty) and measure download speed (kbPerSec).
 */
export async function probePortalHealth(portal, sampleMovies, config) {
  const candidates = (Array.isArray(sampleMovies) ? sampleMovies : [])
    .filter((m) => m && m.streamUrl)
    .slice(0, 2);

  if (candidates.length === 0) {
    return { healthy: true, kbPerSec: 0, latencyMs: null, reason: 'no-movie-samples' };
  }

  const timeoutMs = Math.min(8000, config.vodRequestTimeoutMs || 8000);
  const sampleBytes = 512 * 1024;
  let lastReason = 'probe failed';

  for (const movie of candidates) {
    const started = Date.now();
    try {
      const res = await safeHttpRequest(
        movie.streamUrl,
        {
          headers: {
            'user-agent': config.defaultUserAgent,
            range: `bytes=0-${sampleBytes - 1}`
          },
          timeoutMs
        },
        {
          allowPrivateHosts: config.allowPrivateHosts,
          trustedPrivateCidrs: config.trustedPrivateCidrs,
          maxRedirects: config.maxRedirects
        }
      );

      if (res.statusCode < 200 || res.statusCode >= 300) {
        res.body.on('error', () => {});
        res.body.destroy();
        lastReason = `HTTP ${res.statusCode}`;
        continue;
      }

      const ct = String(res.headers['content-type'] || '').toLowerCase();
      if (ct.includes('text/html') || ct.includes('application/json') || ct.includes('text/plain')) {
        res.body.on('error', () => {});
        res.body.destroy();
        lastReason = `non-media content-type (${ct.split(';')[0]})`;
        continue;
      }

      const read = await readBoundedBody(res.body, { maxBytes: sampleBytes, timeoutMs });
      const elapsedMs = Math.max(1, Date.now() - started);
      if (read.buffer.length < 1024) {
        lastReason = `empty/tiny payload (${read.buffer.length}B)`;
        continue;
      }

      const head = read.buffer.subarray(0, 64).toString('utf8').trimStart().toLowerCase();
      if (head.startsWith('<!doctype') || head.startsWith('<html') || head.startsWith('{')) {
        lastReason = 'HTML/JSON body returned on 200';
        continue;
      }

      const kbPerSec = Math.round((read.buffer.length / 1024) / (elapsedMs / 1000));
      return {
        healthy: true,
        statusCode: res.statusCode,
        kbPerSec,
        latencyMs: elapsedMs,
        reason: null
      };
    } catch (err) {
      lastReason = err.code || err.message || 'network error';
    }
  }

  return {
    healthy: false,
    kbPerSec: 0,
    latencyMs: null,
    reason: lastReason
  };
}

export function flattenSeriesEpisodes(seriesInfo) {
  const episodes = [];
  const raw = seriesInfo?.episodes;
  if (!raw) return episodes;

  if (Array.isArray(raw)) {
    for (const episode of raw) {
      if (episode && typeof episode === 'object') episodes.push(episode);
    }
    return episodes;
  }

  for (const seasonEpisodes of Object.values(raw)) {
    if (!Array.isArray(seasonEpisodes)) continue;
    for (const episode of seasonEpisodes) {
      if (episode && typeof episode === 'object') episodes.push(episode);
    }
  }
  return episodes;
}
