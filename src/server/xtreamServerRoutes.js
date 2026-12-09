import crypto from 'node:crypto';
import express from 'express';
import { isLoopbackAddress } from '../security/controlAuth.js';
import { buildXtreamHlsSiblingUrl } from '../checker/epgService.js';
import { buildSeriesEpisodeUrl, parseEpisodeId } from '../vod/xtreamVod.js';
import { pickBestPerChannel, renderPlaylist } from '../docRegenerator.js';
import { XmltvService } from '../checker/xmltvService.js';

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a || ''));
  const bufB = Buffer.from(String(b || ''));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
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

function extractContainerExt(urlStr, fallback = 'mp4') {
  const m = String(urlStr || '').match(/\.([a-z0-9]{1,8})(?:\?|$)/i);
  return m ? m[1].toLowerCase() : fallback;
}

function stripExt(spec) {
  return String(spec || '').replace(/\.[a-z0-9]{1,8}$/i, '');
}

function toUnixSec(isoStr) {
  if (!isoStr) return 0;
  const ms = Date.parse(isoStr);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : 0;
}

function buildCategoryIndex(names) {
  const unique = [...new Set(names.filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const idByName = new Map();
  const nameById = new Map();
  const list = unique.map((name, idx) => {
    const id = String(idx + 1);
    idByName.set(name, id);
    nameById.set(id, name);
    return { category_id: id, category_name: name, parent_id: 0 };
  });
  return { list, idByName, nameById };
}

/**
 * Localhost-first Xtream Codes API v2 router so desktop/TV IPTV apps like
 * IPTVnator, TiviMate, Kodi, and Smarters can load ALL verified Live TV channels,
 * Movies, TV Shows, Live EPG, and auto-failover streams from one unified login.
 */
export function createXtreamServerRouter({ repo, vod = null, epg = null, xmltv = null, config, executeRelay = null }) {
  const router = express.Router();
  const xmltvSvc = xmltv || new XmltvService({ repo, config });

  const xtreamCors = (req, res, next) => {
    // Only allow cross-origin CORS when ADMIN_TOKEN is set; without a token, block cross-origin browser exfiltration
    if (config.adminToken) {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', '*');
      res.setHeader('Access-Control-Allow-Private-Network', 'true');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  };

  const requireXtreamAuth = ({ jsonAuthFail = false } = {}) => (req, res, next) => {
    const token = config.adminToken;
    const suppliedPass =
      (typeof req.query.password === 'string' && req.query.password) ||
      (typeof req.params.pass === 'string' && req.params.pass) ||
      (typeof req.headers['x-admin-token'] === 'string' && req.headers['x-admin-token']) ||
      '';

    if (token) {
      if (!safeEqual(suppliedPass, token)) {
        if (jsonAuthFail) {
          res.status(200).json({ user_info: { auth: 0, message: 'Invalid password (use ADMIN_TOKEN)' } });
        } else {
          res.status(401).end('Unauthorized');
        }
        return;
      }
      next();
      return;
    }

    // Without ADMIN_TOKEN, strictly restrict Xtream endpoints to loopback & block cross-site browser requests
    if (!isLoopbackAddress(req.socket?.remoteAddress)) {
      res.status(403).json({ error: 'Local Xtream API is restricted to loopback unless ADMIN_TOKEN is set' });
      return;
    }
    const fetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
    const origin = String(req.headers.origin || '');
    const hostHeader = String(req.headers.host || '');
    if (fetchSite === 'cross-site' || (origin && hostHeader && !origin.endsWith(`://${hostHeader}`))) {
      res.status(403).json({ error: 'Cross-origin browser requests require ADMIN_TOKEN' });
      return;
    }
    next();
  };

  const getAllLiveChannels = () => {
    // Pull all active non-hidden Live TV channels with favorites pinned first
    const all = [];
    let page = 1;
    while (true) {
      const res = repo.queryChannelsPaginated({ page, pageSize: 100 });
      all.push(...(res.items || []));
      if (all.length >= res.total || (res.items || []).length === 0) break;
      page += 1;
      if (page > 100) break;
    }
    return all;
  };

  const buildVodCategories = (kind) => {
    if (!vod) return buildCategoryIndex([]);
    const regular = vod.genres(kind, { adult: false });
    const adult = vod.genres(kind, { adult: true });
    return buildCategoryIndex([...regular, ...adult]);
  };

  // ---- GET /player_api.php ----
  router.options('/player_api.php', xtreamCors);
  router.get('/player_api.php', xtreamCors, requireXtreamAuth({ jsonAuthFail: true }), async (req, res, next) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const action = String(req.query.action || '').trim().toLowerCase();
      const username = String(req.query.username || 'local');
      const password = String(req.query.password || 'local');
      const categoryId = req.query.category_id ? String(req.query.category_id) : null;

      // 1. Account / Server Info (no action)
      if (!action) {
        const fromLoopback = isLoopbackAddress(req.socket?.remoteAddress || '');
        const rawProto = fromLoopback && req.headers['x-forwarded-proto']
          ? String(req.headers['x-forwarded-proto']).split(',')[0].trim().toLowerCase()
          : String(req.protocol || 'http').toLowerCase();
        const proto = rawProto === 'https' ? 'https' : 'http';
        const hostHeader = String(req.headers.host || `${config.host}:${config.port}`);
        let hostname = config.host;
        let portStr = String(config.port);
        try {
          const parsedHost = new URL(`${proto}://${hostHeader}`);
          hostname = parsedHost.hostname || config.host;
          portStr = parsedHost.port || (proto === 'https' ? '443' : '80');
        } catch {
          // Keep defaults if Host header is unusual
        }
        const now = new Date();
        res.json({
          user_info: {
            username,
            password,
            message: `${config.addonName} — Local Verified Xtream Server`,
            auth: 1,
            status: 'Active',
            exp_date: '4102444800',
            is_trial: '0',
            active_cons: '0',
            created_at: '1700000000',
            max_connections: String(config.relayMaxConcurrent || 8),
            allowed_output_formats: ['m3u8', 'ts']
          },
          server_info: {
            url: hostname || config.host,
            port: portStr || String(config.port),
            https_port: portStr || String(config.port),
            server_protocol: proto,
            rtmp_port: '0',
            timezone: 'UTC',
            timestamp_now: Math.floor(now.getTime() / 1000),
            time_now: now.toISOString().replace('T', ' ').slice(0, 19)
          }
        });
        return;
      }

      // 2. Live TV Categories
      if (action === 'get_live_categories') {
        const cats = buildCategoryIndex(repo.getActiveGenres());
        res.json(cats.list);
        return;
      }

      // 3. Live TV Streams
      if (action === 'get_live_streams') {
        const cats = buildCategoryIndex(repo.getActiveGenres());
        const filterGroup = categoryId ? cats.nameById.get(categoryId) : null;
        if (categoryId && !filterGroup) {
          res.json([]);
          return;
        }
        const channels = filterGroup
          ? (() => {
              const list = [];
              let p = 1;
              while (true) {
                const r = repo.queryChannelsPaginated({ genre: filterGroup, page: p, pageSize: 100 });
                list.push(...(r.items || []));
                if (list.length >= r.total || (r.items || []).length === 0 || p > 50) break;
                p += 1;
              }
              return list;
            })()
          : getAllLiveChannels();

        const out = [];
        let num = 1;
        for (const ch of channels) {
          const best = ch.streams?.[0];
          if (!best) continue;
          const catId = cats.idByName.get(ch.group) || '1';
          out.push({
            num: num++,
            name: ch.name,
            stream_type: 'live',
            stream_id: best.id,
            stream_icon: ch.logo || '',
            epg_channel_id: ch.id,
            added: String(toUnixSec(best.playableVerifiedAt) || Math.floor(Date.now() / 1000)),
            category_id: catId,
            category_ids: [Number(catId)],
            custom_sid: '',
            tv_archive: 0,
            direct_source: '',
            tv_archive_duration: 0
          });
        }
        res.json(out);
        return;
      }

      // 4. VOD Movie Categories
      if (action === 'get_vod_categories') {
        res.json(buildVodCategories('movie').list);
        return;
      }

      // 5. VOD Movies
      if (action === 'get_vod_streams') {
        if (!vod) {
          res.json([]);
          return;
        }
        const cats = buildVodCategories('movie');
        const filterCat = categoryId ? cats.nameById.get(categoryId) : null;
        if (categoryId && !filterCat) {
          res.json([]);
          return;
        }
        const items = vod.listForXtream('movie', { category: filterCat });
        const out = items.map((item, idx) => {
          const catId = cats.idByName.get(item.group) || '1';
          const rating = item.rating != null ? Number(item.rating) : 0;
          return {
            num: idx + 1,
            name: item.year && !String(item.name).includes(String(item.year)) ? `${item.name} (${item.year})` : item.name,
            stream_type: 'movie',
            stream_id: item.numId,
            stream_icon: item.poster || '',
            rating: rating ? String(rating) : '',
            rating_5based: rating ? Number((rating / 2).toFixed(1)) : 0,
            added: String(Math.floor(Date.now() / 1000)),
            is_adult: item.isAdult ? '1' : '0',
            category_id: catId,
            category_ids: [Number(catId)],
            container_extension: extractContainerExt(item.streamUrl, 'mp4'),
            custom_sid: '',
            direct_source: ''
          };
        });
        res.json(out);
        return;
      }

      // 6. VOD Movie Info
      if (action === 'get_vod_info') {
        if (!vod) {
          res.json({});
          return;
        }
        const vodId = Number.parseInt(req.query.vod_id, 10);
        const item = vod.getItemByNumId('movie', vodId);
        if (!item) {
          res.json({});
          return;
        }
        const cats = buildVodCategories('movie');
        const catId = cats.idByName.get(item.group) || '1';
        const ext = extractContainerExt(item.streamUrl, 'mp4');
        res.json({
          info: {
            movie_image: item.poster || '',
            backdrop_path: item.background ? [item.background] : [],
            plot: item.description || item.name,
            cast: item.cast || '',
            director: item.director || '',
            genre: item.genre || item.group || '',
            releasedate: item.year ? `${item.year}-01-01` : '',
            rating: item.rating ? String(item.rating) : '',
            tmdb_id: '',
            imdb_id: item.imdbId || ''
          },
          movie_data: {
            stream_id: vodId,
            name: item.name,
            added: String(Math.floor(Date.now() / 1000)),
            category_id: catId,
            container_extension: ext,
            custom_sid: '',
            direct_source: ''
          }
        });
        return;
      }

      // 7. Series Categories
      if (action === 'get_series_categories') {
        res.json(buildVodCategories('series').list);
        return;
      }

      // 8. Series List
      if (action === 'get_series') {
        if (!vod) {
          res.json([]);
          return;
        }
        const cats = buildVodCategories('series');
        const filterCat = categoryId ? cats.nameById.get(categoryId) : null;
        if (categoryId && !filterCat) {
          res.json([]);
          return;
        }
        const items = vod.listForXtream('series', { category: filterCat });
        const out = items.map((item, idx) => {
          const catId = cats.idByName.get(item.group) || '1';
          const rating = item.rating != null ? Number(item.rating) : 0;
          return {
            num: idx + 1,
            name: item.name,
            series_id: item.numId,
            cover: item.poster || '',
            plot: item.description || '',
            cast: item.cast || '',
            director: item.director || '',
            genre: item.group || '',
            releaseDate: item.year ? `${item.year}-01-01` : '',
            last_modified: String(Math.floor(Date.now() / 1000)),
            rating: rating ? String(rating) : '',
            rating_5based: rating ? Number((rating / 2).toFixed(1)) : 0,
            backdrop_path: item.background ? [item.background] : [],
            category_id: catId,
            category_ids: [Number(catId)]
          };
        });
        res.json(out);
        return;
      }

      // 9. Series Episodes Info
      if (action === 'get_series_info') {
        if (!vod) {
          res.json({ seasons: [], info: {}, episodes: {} });
          return;
        }
        const seriesId = Number.parseInt(req.query.series_id, 10);
        const item = vod.getItemByNumId('series', seriesId);
        if (!item) {
          res.json({ seasons: [], info: {}, episodes: {} });
          return;
        }
        const meta = await vod.seriesMeta(item, config);
        const episodesBySeason = {};
        const seasonSet = new Set();
        for (const v of (meta.videos || [])) {
          const sNum = Number.isInteger(v.season) ? v.season : 1;
          seasonSet.add(sNum);
          const sKey = String(sNum);
          if (!episodesBySeason[sKey]) episodesBySeason[sKey] = [];
          const parsed = parseEpisodeId(v.id);
          const ext = parsed?.extension || 'mp4';
          episodesBySeason[sKey].push({
            id: v.id,
            episode_num: v.episode ?? 1,
            title: v.title || `Episode ${v.episode ?? 1}`,
            container_extension: ext,
            info: {
              movie_image: v.thumbnail || item.poster || '',
              plot: v.overview || '',
              releasedate: v.released ? v.released.slice(0, 10) : ''
            },
            custom_sid: '',
            added: String(toUnixSec(v.released) || Math.floor(Date.now() / 1000)),
            season: sNum,
            direct_source: ''
          });
        }
        const seasons = [...seasonSet].sort((a, b) => a - b).map((n) => ({
          season_number: n,
          name: `Season ${n}`,
          episode_count: (episodesBySeason[String(n)] || []).length,
          cover: item.poster || ''
        }));

        const cats = buildVodCategories('series');
        res.json({
          seasons,
          info: {
            name: item.name,
            cover: item.poster || '',
            plot: item.description || '',
            cast: item.cast || '',
            director: item.director || '',
            genre: item.group || '',
            releaseDate: item.year ? `${item.year}-01-01` : '',
            rating: item.rating ? String(item.rating) : '',
            backdrop_path: item.background ? [item.background] : [],
            category_id: cats.idByName.get(item.group) || '1'
          },
          episodes: episodesBySeason
        });
        return;
      }

      // 10. Short EPG (Now / Next — checks local XMLTV first, then live Xtream EPG)
      if (action === 'get_short_epg' || action === 'get_simple_data_table') {
        const streamId = Number.parseInt(req.query.stream_id, 10);
        const source = Number.isInteger(streamId) ? repo.getSourceById(streamId) : null;
        if (!source || !config.enableEpg) {
          res.json({ epg_listings: [] });
          return;
        }
        const mirrors = repo.getActiveStreamsForChannel(source.channel_id);
        const meta = repo.getChannelMeta(source.channel_id);
        const allSources = mirrors.length > 0 ? mirrors : [source];
        let info = xmltvSvc.getNowNextForChannel(meta?.channel || { display_name: source.raw_name }, allSources);
        if (!info && epg) {
          info = await epg.getChannelEpg(allSources).catch(() => null);
        }
        const listings = [];
        const pushEntry = (entry, idx) => {
          if (!entry?.title) return;
          const startTs =
            (Number.isFinite(entry.startMs) ? Math.floor(entry.startMs / 1000) : toUnixSec(entry.startIso || entry.start)) ||
            Math.floor(Date.now() / 1000);
          const stopTs =
            (Number.isFinite(entry.endMs) ? Math.floor(entry.endMs / 1000) : toUnixSec(entry.endIso || entry.end)) ||
            (startTs + 3600);
          listings.push({
            id: String(idx),
            epg_id: source.channel_id,
            title: Buffer.from(entry.title, 'utf8').toString('base64'),
            lang: 'en',
            start: new Date(startTs * 1000).toISOString().replace('T', ' ').slice(0, 19),
            end: new Date(stopTs * 1000).toISOString().replace('T', ' ').slice(0, 19),
            description: Buffer.from(entry.description || '', 'utf8').toString('base64'),
            channel_id: source.channel_id,
            start_timestamp: String(startTs),
            stop_timestamp: String(stopTs)
          });
        };
        if (info?.now) pushEntry(info.now, 1);
        if (info?.next) pushEntry(info.next, 2);
        res.json({ epg_listings: listings });
        return;
      }

      res.json([]);
    } catch (err) {
      next(err);
    }
  });

  // ---- Playback: Live TV (/live/:user/:pass/:streamSpec) ----
  router.options('/live/:user/:pass/:streamSpec', xtreamCors);
  router.get('/live/:user/:pass/:streamSpec', xtreamCors, requireXtreamAuth(), async (req, res) => {
    const rawSpec = String(req.params.streamSpec || '');
    const wantHls = /\.m3u8$/i.test(rawSpec);
    const wantTs = /\.ts$/i.test(rawSpec);
    const sourceId = Number.parseInt(stripExt(rawSpec), 10);
    const primary = Number.isInteger(sourceId) ? repo.getSourceById(sourceId) : null;
    if (!primary || !primary.is_active) {
      res.status(404).end('Live stream not found');
      return;
    }

    const candidates = [];
    const seen = new Set();
    const push = (url, headers = {}, sid = null) => {
      if (!url || seen.has(url)) return;
      seen.add(url);
      candidates.push({ url, headers, sourceId: sid });
    };

    const primaryHeaders = parseHeadersJson(primary.headers_json);
    if ((wantHls || (!wantTs && config.xtreamPreferHls)) && primary.hls_sibling_ok !== 0) {
      const sibling = buildXtreamHlsSiblingUrl(primary.url);
      if (sibling) push(sibling, primaryHeaders, primary.id);
    }
    push(primary.url, primaryHeaders, primary.id);

    const mirrors = repo.getActiveStreamsForChannel(primary.channel_id) || [];
    for (const m of mirrors) {
      if (candidates.length >= 4) break;
      if (m.id === primary.id) continue;
      push(m.url, parseHeadersJson(m.headers_json), m.id);
    }

    const forceLoopbackRelay = req.query.forceRelay === '1' && isLoopbackAddress(req.socket?.remoteAddress || '');
    if (executeRelay && (config.enableStreamRelay || forceLoopbackRelay)) {
      await executeRelay(req, res, candidates, { loopbackOnly: forceLoopbackRelay });
      return;
    }
    res.redirect(302, candidates[0].url);
  });

  // ---- Playback: VOD Movie (/movie/:user/:pass/:streamSpec) ----
  router.options('/movie/:user/:pass/:streamSpec', xtreamCors);
  router.get('/movie/:user/:pass/:streamSpec', xtreamCors, requireXtreamAuth(), async (req, res) => {
    if (!vod) {
      res.status(404).end('VOD unavailable');
      return;
    }
    const rawId = stripExt(req.params.streamSpec);
    const movie = rawId.startsWith('docvod_')
      ? vod.getMovie(rawId)
      : vod.getItemByNumId('movie', Number.parseInt(rawId, 10));
    if (!movie) {
      res.status(404).end('Movie not found');
      return;
    }
    const mirrors = Array.isArray(movie.mirrors) && movie.mirrors.length > 0
      ? movie.mirrors
      : [{ streamUrl: movie.streamUrl }];
    const candidates = mirrors
      .filter((m) => m?.streamUrl)
      .slice(0, 3)
      .map((m) => ({ url: m.streamUrl, headers: {}, sourceId: null }));

    if (candidates.length === 0) {
      res.status(404).end('Movie stream unavailable');
      return;
    }
    const forceLoopbackRelay = req.query.forceRelay === '1' && isLoopbackAddress(req.socket?.remoteAddress || '');
    if (executeRelay && (config.enableStreamRelay || forceLoopbackRelay)) {
      await executeRelay(req, res, candidates, { loopbackOnly: forceLoopbackRelay });
      return;
    }
    res.redirect(302, candidates[0].url);
  });

  // ---- Playback: VOD Series Episode (/series/:user/:pass/:streamSpec) ----
  router.options('/series/:user/:pass/:streamSpec', xtreamCors);
  router.get('/series/:user/:pass/:streamSpec', xtreamCors, requireXtreamAuth(), async (req, res) => {
    if (!vod) {
      res.status(404).end('VOD unavailable');
      return;
    }
    const epId = stripExt(req.params.streamSpec);
    const parsed = parseEpisodeId(epId);
    const portal = parsed ? vod.portals.get(parsed.portalId) : null;
    const url = parsed && portal ? buildSeriesEpisodeUrl(portal.url, parsed.episodeId, parsed.extension) : null;
    if (!url) {
      res.status(404).end('Episode not found');
      return;
    }
    if (executeRelay && config.enableStreamRelay) {
      await executeRelay(req, res, [{ url, headers: {}, sourceId: null }]);
      return;
    }
    res.redirect(302, url);
  });

  // ---- M3U Download Endpoint (/get.php) & Minimal XMLTV (/xmltv.php) ----
  router.options('/get.php', xtreamCors);
  router.get('/get.php', xtreamCors, requireXtreamAuth(), (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const rows = pickBestPerChannel(repo.getActiveSourcesForExport({}));
    res.setHeader('Content-Type', 'audio/x-mpegurl; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="verified-iptv.m3u"');
    res.send(rows.length > 0 ? renderPlaylist(rows).content : '#EXTM3U\n');
  });

  router.options('/xmltv.php', xtreamCors);
  router.get('/xmltv.php', xtreamCors, requireXtreamAuth(), (req, res) => {
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.send(xmltvSvc.buildXmltvDocument());
  });

  return router;
}
