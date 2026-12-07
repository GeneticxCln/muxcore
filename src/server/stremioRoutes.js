import express from 'express';

const CATALOG_ID = 'doc_tv_channels';

function parseExtraSegment(extraRaw) {
  const out = {};
  if (!extraRaw) return out;
  const cleaned = String(extraRaw).replace(/\.json$/i, '');
  const params = new URLSearchParams(cleaned);
  for (const [k, v] of params.entries()) {
    out[k] = v;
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

function buildMetaDescription(sources) {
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

  return parts.join(' • ');
}

function buildStreamObject(source, config) {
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
  const behaviorHints = {
    notWebReady: true
  };
  if (customHeaders) {
    behaviorHints.proxyHeaders = {
      request: customHeaders
    };
  }

  return {
    name: nameParts.join(' • '),
    title: titleLine,
    url: source.url,
    behaviorHints
  };
}

/**
 * Stremio Addon Protocol router (strictly read-only, with route-scoped CORS *).
 */
export function createStremioRouter(repo, config) {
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
    const counts = repo.getSummaryCounts();

    const extra = [];
    if (genres.length > 0) {
      extra.push({ name: 'genre', options: genres, isRequired: false });
    }
    extra.push({ name: 'search', isRequired: false });
    extra.push({ name: 'skip', isRequired: false });

    res.setHeader('Cache-Control', 'no-cache');
    res.json({
      id: config.addonId,
      version: config.addonVersion,
      name: config.addonName,
      description: `Verified IPTV channels from doc/ (${counts.active_channels || 0} active channels, ${counts.active_sources || 0} streams)`,
      resources: ['catalog', 'meta', 'stream'],
      types: ['tv'],
      idPrefixes: [config.idPrefix],
      catalogs: [
        {
          type: 'tv',
          id: CATALOG_ID,
          name: 'Live TV',
          extra
        }
      ]
    });
  });

  // GET /catalog/:type/:id.json and /catalog/:type/:id/:extra.json
  const handleCatalog = (req, res) => {
    const type = req.params.type;
    const rawId = String(req.params.id || '').replace(/\.json$/i, '');

    if (type !== 'tv' || rawId !== CATALOG_ID) {
      res.json({ metas: [] });
      return;
    }

    const extra = parseExtraSegment(req.params.extra);
    const genre = extra.genre ? extra.genre.trim() : null;
    const search = extra.search ? extra.search.trim() : null;
    const skip = Number.parseInt(extra.skip || '0', 10) || 0;

    const channels = repo.queryActiveCatalog({
      genre,
      search,
      skip,
      limit: config.catalogPageSize
    });

    const metas = channels.map((ch) => {
      const metaPreview = {
        id: ch.id,
        type: 'tv',
        name: ch.display_name,
        posterShape: 'square',
        genres: ch.group_name ? [ch.group_name] : []
      };
      if (ch.logo_url) metaPreview.poster = ch.logo_url;
      return metaPreview;
    });

    res.setHeader('Cache-Control', 'max-age=30, stale-while-revalidate=60');
    res.json({ metas });
  };

  router.options('/catalog/:type/:id.json', stremioCors);
  router.options('/catalog/:type/:id/:extra.json', stremioCors);
  router.get('/catalog/:type/:id.json', stremioCors, handleCatalog);
  router.get('/catalog/:type/:id/:extra.json', stremioCors, handleCatalog);

  // GET /meta/:type/:id.json
  router.options('/meta/:type/:id.json', stremioCors);
  router.get('/meta/:type/:id.json', stremioCors, (req, res) => {
    const type = req.params.type;
    // Express already decodes route params; decoding again double-decodes and can throw URIError.
    const channelId = String(req.params.id || '').replace(/\.json$/i, '');

    if (type !== 'tv' || !channelId.startsWith(config.idPrefix)) {
      res.json({ meta: null });
      return;
    }

    const result = repo.getChannelMeta(channelId);
    if (!result) {
      res.json({ meta: null });
      return;
    }

    const { channel, sources } = result;
    const meta = {
      id: channel.id,
      type: 'tv',
      name: channel.display_name,
      posterShape: 'square',
      genres: channel.group_name ? [channel.group_name] : [],
      description: buildMetaDescription(sources)
    };
    if (channel.logo_url) {
      meta.poster = channel.logo_url;
      meta.background = channel.logo_url;
    }

    res.setHeader('Cache-Control', 'max-age=30, stale-while-revalidate=60');
    res.json({ meta });
  });

  // GET /stream/:type/:id.json
  router.options('/stream/:type/:id.json', stremioCors);
  router.get('/stream/:type/:id.json', stremioCors, (req, res) => {
    const type = req.params.type;
    const channelId = String(req.params.id || '').replace(/\.json$/i, '');

    if (type !== 'tv' || !channelId.startsWith(config.idPrefix)) {
      res.json({ streams: [] });
      return;
    }

    const sources = repo.getActiveStreamsForChannel(channelId);
    const streams = sources.map((s) => buildStreamObject(s, config));

    res.setHeader('Cache-Control', 'max-age=30, stale-while-revalidate=60');
    res.json({ streams });
  });

  return router;
}
