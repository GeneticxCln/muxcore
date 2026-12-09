import express from 'express';
import { buildXtreamHlsSiblingUrl } from '../checker/epgService.js';
import { resolveRelayBaseUrl } from './streamRelay.js';

const CATALOG_ID = 'doc_tv_channels';
const TV_COUNTRIES_ID = 'doc_tv_countries';
const TV_LANGUAGES_ID = 'doc_tv_languages';
const VOD_MOVIES_ID = 'doc_vod_movies';
const VOD_MOVIES_POPULAR_ID = 'doc_vod_movies_popular';
const VOD_MOVIES_NEW_ID = 'doc_vod_movies_new';
const VOD_MOVIES_COUNTRIES_ID = 'doc_vod_movies_countries';
const VOD_MOVIES_LANGUAGES_ID = 'doc_vod_movies_languages';
const VOD_SERIES_ID = 'doc_vod_series';
const VOD_SERIES_POPULAR_ID = 'doc_vod_series_popular';
const VOD_SERIES_NEW_ID = 'doc_vod_series_new';
const VOD_SERIES_COUNTRIES_ID = 'doc_vod_series_countries';
const VOD_SERIES_LANGUAGES_ID = 'doc_vod_series_languages';
const NSFW_MOVIES_ID = 'doc_nsfw_movies';
const NSFW_SERIES_ID = 'doc_nsfw_series';

const VOD_CATALOGS = new Map([
  [VOD_MOVIES_ID, { type: 'movie', kind: 'movie', adult: false, sort: 'default', facet: 'rawGroup' }],
  [VOD_MOVIES_POPULAR_ID, { type: 'movie', kind: 'movie', adult: false, sort: 'popular', facet: 'category' }],
  [VOD_MOVIES_NEW_ID, { type: 'movie', kind: 'movie', adult: false, sort: 'newest', facet: 'category' }],
  [VOD_MOVIES_COUNTRIES_ID, { type: 'movie', kind: 'movie', adult: false, sort: 'popular', facet: 'country' }],
  [VOD_MOVIES_LANGUAGES_ID, { type: 'movie', kind: 'movie', adult: false, sort: 'popular', facet: 'language' }],
  [VOD_SERIES_ID, { type: 'series', kind: 'series', adult: false, sort: 'default', facet: 'rawGroup' }],
  [VOD_SERIES_POPULAR_ID, { type: 'series', kind: 'series', adult: false, sort: 'popular', facet: 'category' }],
  [VOD_SERIES_NEW_ID, { type: 'series', kind: 'series', adult: false, sort: 'newest', facet: 'category' }],
  [VOD_SERIES_COUNTRIES_ID, { type: 'series', kind: 'series', adult: false, sort: 'popular', facet: 'country' }],
  [VOD_SERIES_LANGUAGES_ID, { type: 'series', kind: 'series', adult: false, sort: 'popular', facet: 'language' }],
  [NSFW_MOVIES_ID, { type: 'movie', kind: 'movie', adult: true, sort: 'default', facet: 'rawGroup' }],
  [NSFW_SERIES_ID, { type: 'series', kind: 'series', adult: true, sort: 'default', facet: 'rawGroup' }]
]);

function formatCountryOption(entry) {
  return `${entry.name} (${entry.code})`;
}

function parseCountryOption(raw) {
  if (!raw) return null;
  const m = String(raw).match(/\(([A-Z]{2})\)\s*$/);
  if (m) return m[1];
  const s = String(raw).trim().toUpperCase();
  return /^[A-Z]{2}$/.test(s) ? s : null;
}

function buildCatalogExtra(genres) {
  const extra = [];
  if (genres.length > 0) {
    extra.push({ name: 'genre', options: genres, isRequired: false });
  }
  extra.push({ name: 'search', isRequired: false });
  extra.push({ name: 'skip', isRequired: false });
  return extra;
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Extracts and parses Stremio's `/catalog/:type/:id/:extra.json` segment from the
 * raw request URL BEFORE Express decodes path params, so percent-encoded `&` (`%26`),
 * `+` (`%2B`), and `=` (`%3D`) inside genre/search values are preserved intact.
 */
function parseExtraFromRequest(req) {
  const out = {};
  if (!req.params.extra) return out;

  let rawExtra = null;
  if (typeof req.originalUrl === 'string') {
    const rawPath = req.originalUrl.split('?')[0];
    const match = rawPath.match(/\/catalog\/[^/]+\/[^/]+\/([^/]+)$/);
    if (match) rawExtra = match[1];
  }

  const cleaned = String(rawExtra ?? req.params.extra).replace(/\.json$/i, '');
  if (!cleaned) return out;

  for (const part of cleaned.split('&')) {
    if (!part) continue;
    const eq = part.indexOf('=');
    const rawKey = eq === -1 ? part : part.slice(0, eq);
    const rawVal = eq === -1 ? '' : part.slice(eq + 1);
    const key = safeDecode(rawKey);
    const val = safeDecode(rawVal);
    if (key) out[key] = val;
  }
  return out;
}

function parseHeadersSafe(headersJson) {
  if (!headersJson) return null;
  try {
    const parsed = JSON.parse(headersJson);
    if (parsed && typeof parsed === 'object' && Object.keys(parsed).length > 0) {
      return parsed;
    }
  } catch {
    // Ignore malformed JSON
  }
  return null;
}

function buildMetaDescription(sources, epg = null) {
  if (!Array.isArray(sources) || sources.length === 0) {
    return '0 verified streams';
  }
  const count = sources.length;
  const best = sources[0];
  const parts = [`${count} verified stream${count === 1 ? '' : 's'}`];

  if (best.resolution) parts.push(`Best: ${best.resolution}`);
  if (best.video_codec) {
    parts.push(best.audio_codec ? `${best.video_codec}/${best.audio_codec}` : best.video_codec);
  }
  if (Number.isFinite(best.latency_ms)) parts.push(`${best.latency_ms}ms`);
  if (best.playable_verified_at) {
    parts.push(`Verified: ${best.playable_verified_at.replace('T', ' ').slice(0, 19)} UTC`);
  }
  if (best.consecutive_failures > 0 || best.present_in_doc === 0) {
    parts.push('Last-known-good grace period');
  }

  const lines = [parts.join(' • ')];
  if (epg?.now?.title) {
    const windowStr = epg.now.start && epg.now.end ? ` (${epg.now.start}–${epg.now.end} UTC)` : '';
    lines.push(`Now: ${epg.now.title}${windowStr}`);
    if (epg.next?.title) {
      lines.push(`Next: ${epg.next.title}`);
    }
  }

  return lines.join('\n');
}

function buildStreamObjectsForSource(source, config, { relayUrlFn = null } = {}) {
  const isGrace = source.consecutive_failures > 0 || source.present_in_doc === 0;
  const nameParts = [config.addonName];
  if (source.resolution) nameParts.push(source.resolution);
  if (isGrace) nameParts.push('Grace');

  const metaParts = [];
  if (source.source_type === 'hls') metaParts.push('HLS');
  else if (source.source_type === 'direct_media') metaParts.push('Direct');
  if (source.video_codec) {
    metaParts.push(source.audio_codec ? `${source.video_codec}/${source.audio_codec}` : source.video_codec);
  }
  if (Number.isFinite(source.latency_ms)) metaParts.push(`${source.latency_ms}ms`);

  const titleLine = metaParts.length > 0
    ? `${source.raw_name}\n${metaParts.join(' • ')}`
    : source.raw_name;

  const customHeaders = parseHeadersSafe(source.headers_json);
  const nonWebCodec = ['hevc', 'h265', 'eac3', 'ac3', 'mp2', 'mpeg2video'].includes(
    String(source.video_codec || '').toLowerCase()
  ) || ['eac3', 'ac3', 'mp2'].includes(String(source.audio_codec || '').toLowerCase());
  const needsNative = Boolean(customHeaders) || source.source_type !== 'hls' || nonWebCodec;
  const behaviorHints = {};
  if (needsNative) behaviorHints.notWebReady = true;
  if (customHeaders) {
    behaviorHints.proxyHeaders = {
      request: customHeaders
    };
  }

  const results = [];

  // For Xtream raw .ts streams, offer the HLS (.m3u8) sibling first when XTREAM_PREFER_HLS=true
  // unless a scan confirmed the provider does not support HLS (hls_sibling_ok === 0).
  const hlsSibling = config.xtreamPreferHls &&
    source.source_type === 'direct_media' &&
    source.hls_sibling_ok !== 0
    ? buildXtreamHlsSiblingUrl(source.url)
    : null;

  if (hlsSibling) {
    const hlsHints = {};
    if (Boolean(customHeaders) || nonWebCodec) hlsHints.notWebReady = true;
    if (customHeaders) hlsHints.proxyHeaders = { request: customHeaders };
    const hlsMeta = ['HLS', ...metaParts.filter((p) => p !== 'Direct')];
    results.push({
      name: [...nameParts, 'HLS'].join(' • '),
      title: `${source.raw_name}\n${hlsMeta.join(' • ')}`,
      url: hlsSibling,
      ...(Object.keys(hlsHints).length > 0 ? { behaviorHints: hlsHints } : {})
    });
  }

  results.push({
    name: nameParts.join(' • '),
    title: titleLine,
    url: source.url,
    ...(Object.keys(behaviorHints).length > 0 ? { behaviorHints } : {})
  });

  if (typeof relayUrlFn === 'function') {
    const relayUrl = relayUrlFn({ k: 'tv', id: source.id, hls: Boolean(hlsSibling) });
    if (relayUrl) {
      results.push({
        name: [...nameParts, 'Relay'].join(' • '),
        title: `${source.raw_name}\nRelayed via addon (HTTPS/headers safe)`,
        url: relayUrl,
        ...(nonWebCodec || !hlsSibling ? { behaviorHints: { notWebReady: true } } : {})
      });
    }
  }

  return results;
}

/**
 * Stremio Addon Protocol router (strictly read-only, with route-scoped CORS *).
 */
export function createStremioRouter(repo, config, vod = null, { epg = null, xmltv = null, relaySigner = null } = {}) {
  const router = express.Router();

  // Route-scoped CORS middleware applied ONLY to Stremio protocol paths (never falls through to /api/* or /)
  const stremioCors = (req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', '*');
    // Required by Chromium / Stremio v5 / Stremio Web Private Network Access when fetching 127.0.0.1 from https://app.strem.io
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  };

  // GET /manifest.json
  router.options('/manifest.json', stremioCors);
  router.get('/manifest.json', stremioCors, (req, res) => {
    const genres = repo.getActiveGenres();
    const tvCountries = (repo.getActiveCountries?.() || []).map(formatCountryOption);
    const tvLanguages = (repo.getActiveLanguages?.() || []).map((l) => l.name);
    const summaryCounts = repo.getSummaryCounts();
    const hasVod = Boolean(vod?.hasContent?.());
    const vodCounts = vod?.counts?.() || { movies: 0, series: 0, adultMovies: 0, adultSeries: 0 };

    const types = ['tv'];
    const idPrefixes = [config.idPrefix];
    const catalogs = [
      {
        type: 'tv',
        id: CATALOG_ID,
        name: 'Live TV',
        extra: buildCatalogExtra(genres)
      }
    ];
    if (tvCountries.length > 0) {
      catalogs.push({
        type: 'tv',
        id: TV_COUNTRIES_ID,
        name: 'Live TV by Country',
        extra: buildCatalogExtra(tvCountries)
      });
    }
    if (tvLanguages.length > 0) {
      catalogs.push({
        type: 'tv',
        id: TV_LANGUAGES_ID,
        name: 'Live TV by Language',
        extra: buildCatalogExtra(tvLanguages)
      });
    }

    if (hasVod) {
      types.push('movie', 'series');
      // Include 'tt' so Stremio also queries our VOD mirrors from Cinemeta/IMDb pages (with OpenSubtitles!)
      idPrefixes.push('docvod_', 'docseries_', 'docsep_', 'tt');

      const movieFacets = vod.facets?.('movie', { adult: false }) || { categories: [], countries: [], languages: [] };
      const seriesFacets = vod.facets?.('series', { adult: false }) || { categories: [], countries: [], languages: [] };
      const movieCatNames = movieFacets.categories.map((c) => c.name);
      const movieCountryOpts = movieFacets.countries.map(formatCountryOption);
      const movieLangNames = movieFacets.languages.map((l) => l.name);
      const seriesCatNames = seriesFacets.categories.map((c) => c.name);
      const seriesCountryOpts = seriesFacets.countries.map(formatCountryOption);
      const seriesLangNames = seriesFacets.languages.map((l) => l.name);

      catalogs.push({
        type: 'movie',
        id: VOD_MOVIES_POPULAR_ID,
        name: 'Popular Movies',
        extra: buildCatalogExtra(movieCatNames)
      });
      catalogs.push({
        type: 'movie',
        id: VOD_MOVIES_NEW_ID,
        name: 'New & Recently Added Movies',
        extra: buildCatalogExtra(movieCatNames)
      });
      if (movieCountryOpts.length > 0) {
        catalogs.push({
          type: 'movie',
          id: VOD_MOVIES_COUNTRIES_ID,
          name: 'Movies by Country',
          extra: buildCatalogExtra(movieCountryOpts)
        });
      }
      if (movieLangNames.length > 0) {
        catalogs.push({
          type: 'movie',
          id: VOD_MOVIES_LANGUAGES_ID,
          name: 'Movies by Language',
          extra: buildCatalogExtra(movieLangNames)
        });
      }
      catalogs.push({
        type: 'movie',
        id: VOD_MOVIES_ID,
        name: 'Movies',
        extra: buildCatalogExtra(vod.genres('movie', { adult: false }))
      });

      catalogs.push({
        type: 'series',
        id: VOD_SERIES_POPULAR_ID,
        name: 'Popular TV Shows',
        extra: buildCatalogExtra(seriesCatNames)
      });
      catalogs.push({
        type: 'series',
        id: VOD_SERIES_NEW_ID,
        name: 'New & Recently Added TV Shows',
        extra: buildCatalogExtra(seriesCatNames)
      });
      if (seriesCountryOpts.length > 0) {
        catalogs.push({
          type: 'series',
          id: VOD_SERIES_COUNTRIES_ID,
          name: 'TV Shows by Country',
          extra: buildCatalogExtra(seriesCountryOpts)
        });
      }
      if (seriesLangNames.length > 0) {
        catalogs.push({
          type: 'series',
          id: VOD_SERIES_LANGUAGES_ID,
          name: 'TV Shows by Language',
          extra: buildCatalogExtra(seriesLangNames)
        });
      }
      catalogs.push({
        type: 'series',
        id: VOD_SERIES_ID,
        name: 'TV Shows',
        extra: buildCatalogExtra(vod.genres('series', { adult: false }))
      });

      if (vodCounts.adultMovies > 0) {
        catalogs.push({
          type: 'movie',
          id: NSFW_MOVIES_ID,
          name: 'NSFW Movies',
          extra: buildCatalogExtra(vod.genres('movie', { adult: true }))
        });
      }
      if (vodCounts.adultSeries > 0) {
        catalogs.push({
          type: 'series',
          id: NSFW_SERIES_ID,
          name: 'NSFW TV Shows',
          extra: buildCatalogExtra(vod.genres('series', { adult: true }))
        });
      }
    }

    res.setHeader('Cache-Control', 'no-cache');
    res.json({
      id: config.addonId,
      version: config.addonVersion,
      name: config.addonName,
      description: `Verified IPTV channels from doc/ (${summaryCounts.active_channels || 0} active channels, ${summaryCounts.active_sources || 0} streams)` +
        (hasVod ? ` plus ${vodCounts.movies} movies and ${vodCounts.series} series` : ''),
      resources: ['catalog', 'meta', 'stream'],
      types,
      idPrefixes,
      catalogs
    });
  });

  // GET /catalog/:type/:id.json and /catalog/:type/:id/:extra.json
  const handleCatalog = (req, res) => {
    const type = req.params.type;
    const rawId = String(req.params.id || '').replace(/\.json$/i, '');
    const extra = parseExtraFromRequest(req);
    const genre = extra.genre ? extra.genre.trim() : null;
    const search = extra.search ? extra.search.trim() : null;
    const skip = Math.max(0, Number.parseInt(extra.skip || '0', 10) || 0);

    if (type === 'tv' && (rawId === CATALOG_ID || rawId === TV_COUNTRIES_ID || rawId === TV_LANGUAGES_ID)) {
      const queryOpts = {
        search,
        skip,
        limit: config.catalogPageSize
      };
      if (rawId === TV_COUNTRIES_ID) {
        queryOpts.country = parseCountryOption(genre);
        queryOpts.sort = 'popular';
      } else if (rawId === TV_LANGUAGES_ID) {
        queryOpts.language = genre;
        queryOpts.sort = 'popular';
      } else {
        queryOpts.genre = genre;
      }

      const channels = repo.queryActiveCatalog(queryOpts);

      const metas = channels.map((ch) => {
        const metaGenres = [];
        if (ch.category && ch.category !== 'General') metaGenres.push(ch.category);
        if (ch.group_name && !metaGenres.includes(ch.group_name)) metaGenres.push(ch.group_name);
        if (ch.country) metaGenres.push(ch.country);
        const metaPreview = {
          id: ch.id,
          type: 'tv',
          name: ch.display_name,
          posterShape: 'square',
          genres: metaGenres
        };
        if (ch.logo_url) metaPreview.poster = ch.logo_url;
        return metaPreview;
      });

      res.setHeader('Cache-Control', 'max-age=30, stale-while-revalidate=60');
      res.json({ metas });
      return;
    }

    const vodCatalog = VOD_CATALOGS.get(rawId);
    if (vod && vodCatalog && vodCatalog.type === type) {
      const vodOpts = {
        adult: vodCatalog.adult,
        sort: vodCatalog.sort || 'default',
        search,
        skip,
        limit: config.catalogPageSize
      };
      if (genre) {
        if (vodCatalog.facet === 'category') vodOpts.category = genre;
        else if (vodCatalog.facet === 'country') vodOpts.country = parseCountryOption(genre);
        else if (vodCatalog.facet === 'language') vodOpts.language = genre;
        else vodOpts.genre = genre;
      }
      const result = vod.query(vodCatalog.kind, vodOpts);
      const metas = result.items.map((item) =>
        vodCatalog.kind === 'movie' ? vod.moviePreview(item) : vod.seriesPreview(item)
      );
      res.setHeader('Cache-Control', 'max-age=30, stale-while-revalidate=60');
      res.json({ metas });
      return;
    }

    res.json({ metas: [] });
  };

  router.options('/catalog/:type/:id.json', stremioCors);
  router.options('/catalog/:type/:id/:extra.json', stremioCors);
  router.get('/catalog/:type/:id.json', stremioCors, handleCatalog);
  router.get('/catalog/:type/:id/:extra.json', stremioCors, handleCatalog);

  // GET /meta/:type/:id.json
  router.options('/meta/:type/:id.json', stremioCors);
  router.get('/meta/:type/:id.json', stremioCors, async (req, res, next) => {
    try {
      const type = req.params.type;
      // Express already decodes route params; decoding again double-decodes and can throw URIError.
      const itemId = String(req.params.id || '').replace(/\.json$/i, '');

      if (vod && type === 'movie' && itemId.startsWith('docvod_')) {
        const item = vod.getMovie(itemId);
        res.setHeader('Cache-Control', 'max-age=30, stale-while-revalidate=60');
        res.json({ meta: item ? vod.movieMeta(item) : null });
        return;
      }

      if (vod && type === 'series' && itemId.startsWith('docseries_')) {
        const item = vod.getSeries(itemId);
        if (!item) {
          res.json({ meta: null });
          return;
        }
        const meta = await vod.seriesMeta(item, config);
        res.setHeader('Cache-Control', 'max-age=30, stale-while-revalidate=60');
        res.json({ meta });
        return;
      }

      if (type !== 'tv' || !itemId.startsWith(config.idPrefix)) {
        res.json({ meta: null });
        return;
      }

      const result = repo.getChannelMeta(itemId);
      if (!result) {
        res.json({ meta: null });
        return;
      }

      const { channel, sources } = result;
      // Check local XMLTV EPG first (instant SQLite), then race live Xtream EPG against 700ms timeout
      let epgInfo = null;
      if (config.enableEpg) {
        if (xmltv) {
          const localXmltv = xmltv.getNowNextForChannel(channel, sources);
          if (localXmltv && (localXmltv.now || localXmltv.next)) {
            epgInfo = localXmltv;
          }
        }
        if (!epgInfo && epg) {
          epgInfo = await Promise.race([
            epg.getChannelEpg(sources).catch(() => null),
            new Promise((resolve) => setTimeout(() => resolve(null), 700))
          ]);
        }
      }
      const meta = {
        id: channel.id,
        type: 'tv',
        name: channel.display_name,
        posterShape: 'square',
        genres: channel.group_name ? [channel.group_name] : [],
        description: buildMetaDescription(sources, epgInfo)
      };
      if (channel.logo_url) {
        meta.poster = channel.logo_url;
        meta.background = channel.logo_url;
      }

      res.setHeader('Cache-Control', 'max-age=30, stale-while-revalidate=60');
      res.json({ meta });
    } catch (err) {
      next(err);
    }
  });

  // GET /stream/:type/:id.json
  router.options('/stream/:type/:id.json', stremioCors);
  router.get('/stream/:type/:id.json', stremioCors, async (req, res, next) => {
    try {
      const type = req.params.type;
      const itemId = String(req.params.id || '').replace(/\.json$/i, '');
      const relayBase = config.enableStreamRelay && relaySigner ? resolveRelayBaseUrl(req, config) : null;
      const relayUrlFn = relayBase
        ? (payload) => `${relayBase}/play/${relaySigner.sign(payload)}`
        : null;

      if (vod && type === 'movie' && itemId.startsWith('docvod_')) {
        const item = vod.getMovie(itemId);
        res.setHeader('Cache-Control', 'max-age=30, stale-while-revalidate=60');
        res.json({ streams: item ? vod.movieStreams(item, config, { relayUrlFn }) : [] });
        return;
      }

      if (vod && type === 'series' && itemId.startsWith('docsep_')) {
        res.setHeader('Cache-Control', 'max-age=30, stale-while-revalidate=60');
        res.json({ streams: vod.seriesStreams(itemId, config, { relayUrlFn }) });
        return;
      }

      // IMDb / Cinemeta integration: serve matching VOD mirrors on `tt...` movie & `tt...:S:E` series pages
      if (vod && (type === 'movie' || type === 'series') && /^tt\d+/i.test(itemId)) {
        const streams = await vod.resolveImdbStreams(type, itemId, config, { relayUrlFn });
        res.setHeader('Cache-Control', 'max-age=30, stale-while-revalidate=60');
        res.json({ streams });
        return;
      }

      if (type !== 'tv' || !itemId.startsWith(config.idPrefix)) {
        res.json({ streams: [] });
        return;
      }

      const sources = repo.getActiveStreamsForChannel(itemId);
      const streams = sources.flatMap((s) => buildStreamObjectsForSource(s, config, { relayUrlFn }));

      res.setHeader('Cache-Control', 'max-age=30, stale-while-revalidate=60');
      res.json({ streams });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
