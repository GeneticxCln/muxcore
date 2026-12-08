import fs from 'node:fs';
import path from 'node:path';
import { safeHttpRequest } from '../security/ssrf.js';
import { readBoundedBody } from '../checker/httpStages.js';
import {
  buildSeriesEpisodeUrl,
  episodeId,
  fetchSeriesInfo,
  flattenSeriesEpisodes,
  parseEpisodeId
} from './xtreamVod.js';

function normalizeMatchTitle(raw) {
  return String(raw || '')
    .normalize('NFKD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
    .replace(/^(?:[a-z]{2,3}\s*[-|:]\s*)+/i, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function matchesLanguageTokens(item, tokens) {
  if (!tokens || tokens.length === 0) return false;
  const hay = `${item.group || ''} ${item.name || ''}`.toLowerCase();
  return tokens.some((tok) => {
    const escaped = tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:[^a-z0-9]|$)`, 'i').test(hay);
  });
}

function absoluteAsset(value, fallbackBase) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  try {
    const u = new URL(raw, fallbackBase);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
}

function isoFromUnix(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  const ms = n > 1e12 ? n : n * 1000;
  try {
    return new Date(ms).toISOString();
  } catch {
    return undefined;
  }
}

/**
 * Read-only view over the imported Xtream VOD cache. The cache holds portal
 * URLs because series metadata is resolved lazily; it is written under data/
 * with owner-only permissions and is never exposed through Stremio IDs.
 */
export class VodStore {
  constructor({ cachePath, includeLanguages = [], excludeLanguages = [] }) {
    this.cachePath = cachePath;
    this.includeLanguages = Array.isArray(includeLanguages) ? includeLanguages : [];
    this.excludeLanguages = Array.isArray(excludeLanguages) ? excludeLanguages : [];
    this.portals = new Map();
    this.movies = [];
    this.series = [];
    this.loaded = false;
    this.generatedAt = null;
    this.seriesInfoCache = new Map();
    this.seriesInfoTtlMs = 10 * 60 * 1000;
    this.seriesInfoMaxEntries = 500;
    this.cinemetaCache = new Map();
    this.cinemetaTtlMs = 24 * 60 * 60 * 1000;
    this._index = null;
  }

  _passesLanguageFilter(item) {
    if (this.excludeLanguages.length > 0 && matchesLanguageTokens(item, this.excludeLanguages)) {
      return false;
    }
    if (this.includeLanguages.length > 0 && !matchesLanguageTokens(item, this.includeLanguages)) {
      return false;
    }
    return true;
  }

  _rebuildIndex() {
    const sortAlpha = (a, b) =>
      String(a.name || '').localeCompare(String(b.name || ''), undefined, { sensitivity: 'base' })
      || String(a.id).localeCompare(String(b.id));

    const buildKindIndex = (items) => {
      const byId = new Map();
      const byImdb = new Map();
      const byTitleYear = new Map();
      const byTitle = new Map();
      const regular = [];
      const adult = [];
      const searchText = new Map();

      for (const item of items) {
        if (!this._passesLanguageFilter(item)) continue;
        byId.set(item.id, item);
        if (item.imdbId && !byImdb.has(item.imdbId)) {
          byImdb.set(item.imdbId, item);
        }
        const normTitle = normalizeMatchTitle(item.name);
        if (normTitle) {
          if (item.year) {
            const tyKey = `${normTitle}|${item.year}`;
            if (!byTitleYear.has(tyKey)) byTitleYear.set(tyKey, item);
          }
          if (!byTitle.has(normTitle)) byTitle.set(normTitle, item);
        }
        if (item.isAdult) adult.push(item);
        else regular.push(item);
        searchText.set(
          item.id,
          [item.name, item.group, item.genre, item.year, item.director, item.cast, item.imdbId]
            .filter(Boolean)
            .join(' ')
            .toLowerCase()
        );
      }

      regular.sort(sortAlpha);
      adult.sort(sortAlpha);

      const buildBucket = (sorted) => {
        const byGenre = new Map();
        for (const item of sorted) {
          if (!item.group) continue;
          let list = byGenre.get(item.group);
          if (!list) {
            list = [];
            byGenre.set(item.group, list);
          }
          list.push(item);
        }
        const genres = [...byGenre.keys()].sort((a, b) => a.localeCompare(b));
        const topGenres = [...byGenre.entries()]
          .map(([genre, list]) => ({ genre, count: list.length }))
          .sort((a, b) => b.count - a.count || a.genre.localeCompare(b.genre));
        return { all: sorted, byGenre, genres, topGenres };
      };

      return {
        byId,
        byImdb,
        byTitleYear,
        byTitle,
        searchText,
        regular: buildBucket(regular),
        adult: buildBucket(adult)
      };
    };

    this._index = {
      moviesRef: this.movies,
      seriesRef: this.series,
      movie: buildKindIndex(this.movies),
      series: buildKindIndex(this.series)
    };
  }

  _ensureIndex() {
    if (!this._index || this._index.moviesRef !== this.movies || this._index.seriesRef !== this.series) {
      this._rebuildIndex();
    }
    return this._index;
  }

  load() {
    this.reload({ initialize: true });
    return this;
  }

  reload({ initialize = false } = {}) {
    if (!this.cachePath || !fs.existsSync(this.cachePath)) {
      if (initialize) {
        this.movies = [];
        this.series = [];
        this.portals = new Map();
        this.generatedAt = null;
        this.loaded = true;
        this._rebuildIndex();
      }
      return { ok: true, empty: true, counts: this.counts() };
    }

    try {
      const parsed = JSON.parse(fs.readFileSync(this.cachePath, 'utf8'));
      this.movies = Array.isArray(parsed.movies) ? parsed.movies : [];
      this.series = Array.isArray(parsed.series) ? parsed.series : [];
      this.generatedAt = parsed.generatedAt || null;
      this.portals = new Map(
        (Array.isArray(parsed.portals) ? parsed.portals : [])
          .filter((p) => p && p.id && p.url)
          .map((p) => [p.id, p])
      );
      this.seriesInfoCache.clear();
      this.lastLoadedAt = new Date().toISOString();
      this.loaded = true;
      this._rebuildIndex();
      return { ok: true, counts: this.counts() };
    } catch (err) {
      // Keep serving the previous catalog if an atomic replacement is malformed.
      console.warn(`[vod] Could not reload ${this.cachePath}: ${err.message}`);
      return { ok: false, error: err.message, counts: this.counts() };
    }
  }

  watch({ debounceMs = 750, onReload } = {}) {
    if (!this.cachePath) return null;
    const dir = path.dirname(this.cachePath);
    const basename = path.basename(this.cachePath);
    let timer = null;
    let watcher;

    try {
      watcher = fs.watch(dir, { persistent: false }, (_eventType, filename) => {
        if (filename && filename !== basename) return;
        clearTimeout(timer);
        timer = setTimeout(() => {
          const result = this.reload();
          if (result.ok && !result.empty && onReload) onReload(result);
        }, debounceMs);
      });
    } catch (err) {
      console.warn(`[vod] Could not watch ${dir}: ${err.message}`);
      return null;
    }

    watcher.on('error', (err) => {
      console.warn(`[vod] Cache watcher error: ${err.message}`);
    });

    return {
      close() {
        clearTimeout(timer);
        watcher.close();
      }
    };
  }

  hasContent() {
    return this.movies.length > 0 || this.series.length > 0;
  }

  counts() {
    const idx = this._ensureIndex();
    return {
      movies: idx.movie.regular.all.length + idx.movie.adult.all.length,
      series: idx.series.regular.all.length + idx.series.adult.all.length,
      adultMovies: idx.movie.adult.all.length,
      adultSeries: idx.series.adult.all.length,
      portals: this.portals.size
    };
  }

  topGenres(kind, { adult = false, limit = 15 } = {}) {
    const idx = this._ensureIndex();
    const kindIdx = idx[kind];
    if (!kindIdx) return [];
    const bucket = adult ? kindIdx.adult : kindIdx.regular;
    return bucket.topGenres.slice(0, limit);
  }

  genres(kind, { adult = false } = {}) {
    const idx = this._ensureIndex();
    const kindIdx = idx[kind];
    if (!kindIdx) return [];
    return (adult ? kindIdx.adult : kindIdx.regular).genres;
  }

  query(kind, { adult = false, genre = null, search = null, skip = 0, limit = 100 } = {}) {
    const safeSkip = Math.max(0, Number.parseInt(skip, 10) || 0);
    const safeLimit = Math.max(1, Math.min(200, Number.parseInt(limit, 10) || 100));
    const needle = String(search || '').trim().toLowerCase();

    const idx = this._ensureIndex();
    const kindIdx = idx[kind];
    if (!kindIdx) return { total: 0, items: [] };

    const bucket = adult ? kindIdx.adult : kindIdx.regular;
    const baseList = genre ? (bucket.byGenre.get(genre) || []) : bucket.all;

    if (!needle) {
      return {
        total: baseList.length,
        items: baseList.slice(safeSkip, safeSkip + safeLimit)
      };
    }

    const searchText = kindIdx.searchText;
    const matched = [];
    for (const item of baseList) {
      const hay = searchText.get(item.id) || '';
      if (hay.includes(needle)) matched.push(item);
    }

    return {
      total: matched.length,
      items: matched.slice(safeSkip, safeSkip + safeLimit)
    };
  }

  getMovie(id) {
    return this._ensureIndex().movie.byId.get(id) || null;
  }

  getSeries(id) {
    return this._ensureIndex().series.byId.get(id) || null;
  }

  getMovieByImdb(imdbId) {
    return this._ensureIndex().movie.byImdb.get(String(imdbId || '').toLowerCase()) || null;
  }

  getSeriesByImdb(imdbId) {
    return this._ensureIndex().series.byImdb.get(String(imdbId || '').toLowerCase()) || null;
  }

  findByTitleYear(kind, title, year = null) {
    const idx = this._ensureIndex()[kind];
    if (!idx) return null;
    const norm = normalizeMatchTitle(title);
    if (!norm) return null;
    if (year) {
      const exact = idx.byTitleYear.get(`${norm}|${year}`);
      if (exact) return exact;
      // Allow +/- 1 year tolerance for international release date skew
      const prev = idx.byTitleYear.get(`${norm}|${Number(year) - 1}`);
      if (prev) return prev;
      const next = idx.byTitleYear.get(`${norm}|${Number(year) + 1}`);
      if (next) return next;
    }
    return idx.byTitle.get(norm) || null;
  }

  async _lookupCinemeta(type, imdbId, config) {
    const key = `${type}:${imdbId}`;
    const now = Date.now();
    const cached = this.cinemetaCache.get(key);
    if (cached && now - cached.at < this.cinemetaTtlMs) return cached.meta;

    let meta = null;
    if (config?.enableCinemetaLookup !== false) {
      try {
        const res = await safeHttpRequest(
          `https://v3-cinemeta.strem.io/meta/${encodeURIComponent(type)}/${encodeURIComponent(imdbId)}.json`,
          { headers: { accept: 'application/json', 'user-agent': config?.defaultUserAgent || 'StremioAddon/1.0' }, timeoutMs: 3000 },
          { allowPrivateHosts: false, maxRedirects: 3 }
        );
        if (res.statusCode >= 200 && res.statusCode < 300) {
          const read = await readBoundedBody(res.body, { maxBytes: 256 * 1024, timeoutMs: 3000 });
          const parsed = JSON.parse(read.buffer.toString('utf8'));
          if (parsed?.meta?.name) {
            const yearMatch = String(parsed.meta.releaseInfo || parsed.meta.year || '').match(/(?:19|20)\d{2}/);
            meta = {
              name: parsed.meta.name,
              year: yearMatch ? Number.parseInt(yearMatch[0], 10) : null
            };
          }
        } else {
          res.body.on('error', () => {});
          res.body.destroy();
        }
      } catch {
        // Best-effort lookup only
      }
    }

    if (this.cinemetaCache.size >= 1000) {
      const oldest = this.cinemetaCache.keys().next().value;
      if (oldest !== undefined) this.cinemetaCache.delete(oldest);
    }
    this.cinemetaCache.set(key, { at: now, meta });
    return meta;
  }

  /**
   * Resolves Stremio IMDb stream requests (`tt123456` for movies, `tt123456:1:2` for series)
   * against local VOD items so OpenSubtitles and Cinemeta work seamlessly.
   */
  async resolveImdbStreams(type, rawId, config, options = {}) {
    if (type === 'movie') {
      const imdbId = String(rawId || '').toLowerCase();
      if (!/^tt\d{5,10}$/.test(imdbId)) return [];
      let movie = this.getMovieByImdb(imdbId);
      if (!movie) {
        const cm = await this._lookupCinemeta('movie', imdbId, config);
        if (cm) movie = this.findByTitleYear('movie', cm.name, cm.year);
      }
      return movie ? this.movieStreams(movie, config, options) : [];
    }

    if (type === 'series') {
      const match = String(rawId || '').match(/^(tt\d{5,10}):(\d+):(\d+)$/i);
      if (!match) return [];
      const imdbId = match[1].toLowerCase();
      const targetSeason = Number.parseInt(match[2], 10);
      const targetEpisode = Number.parseInt(match[3], 10);
      let show = this.getSeriesByImdb(imdbId);
      if (!show) {
        const cm = await this._lookupCinemeta('series', imdbId, config);
        if (cm) show = this.findByTitleYear('series', cm.name, cm.year);
      }
      if (!show) return [];
      try {
        const episodes = await this._seriesEpisodes(show, config);
        const ep = episodes.find((e) => e.season === targetSeason && e.episode === targetEpisode);
        if (!ep) return [];
        return this.seriesStreams(ep.id, config, options);
      } catch {
        return [];
      }
    }

    return [];
  }

  moviePreview(item) {
    const meta = {
      id: item.id,
      type: 'movie',
      name: item.name,
      posterShape: 'poster',
      genres: item.group ? [item.group] : []
    };
    if (item.poster) meta.poster = item.poster;
    if (item.year) meta.releaseInfo = String(item.year);
    return meta;
  }

  seriesPreview(item) {
    const meta = {
      id: item.id,
      type: 'series',
      name: item.name,
      posterShape: 'poster',
      genres: item.group ? [item.group] : []
    };
    if (item.poster) meta.poster = item.poster;
    if (item.year) meta.releaseInfo = String(item.year);
    return meta;
  }

  movieMeta(item) {
    const meta = {
      id: item.id,
      type: 'movie',
      name: item.name,
      posterShape: 'poster',
      description: item.description || item.name,
      genres: item.group ? [item.group] : []
    };
    if (item.poster) meta.poster = item.poster;
    if (item.year) meta.releaseInfo = String(item.year);
    if (item.rating) meta.imdbRating = String(item.rating);
    if (item.imdbId) meta.imdb_id = item.imdbId;
    return meta;
  }

  async seriesMeta(item, config) {
    let episodes = [];
    try {
      episodes = await this._seriesEpisodes(item, config);
    } catch (err) {
      console.warn(`[vod] Series metadata unavailable for ${item.id}: ${err.message}`);
    }

    const portal = this.portals.get(item.portalId);
    const base = portal?.url ? new URL(portal.url).origin : undefined;
    const videos = episodes.map((ep) => {
      const video = {
        id: ep.id,
        title: ep.title,
        season: ep.season,
        episode: ep.episode,
        overview: ep.overview || undefined
      };
      const thumbnail = absoluteAsset(ep.thumbnail, base);
      if (thumbnail) video.thumbnail = thumbnail;
      if (ep.released) video.released = ep.released;
      return video;
    });

    const meta = {
      id: item.id,
      type: 'series',
      name: item.name,
      posterShape: 'poster',
      description: item.description || item.name,
      genres: item.group ? [item.group] : [],
      videos
    };
    if (item.poster) meta.poster = item.poster;
    if (item.background) meta.background = item.background;
    if (item.year) meta.releaseInfo = String(item.year);
    if (item.rating) meta.imdbRating = String(item.rating);
    if (item.imdbId) meta.imdb_id = item.imdbId;
    if (item.cast) meta.cast = item.cast.split(',').map((s) => s.trim()).filter(Boolean);
    if (item.director) meta.director = item.director.split(',').map((s) => s.trim()).filter(Boolean);
    return meta;
  }

  async _seriesEpisodes(item, config) {
    const candidates = Array.isArray(item.mirrors) && item.mirrors.length > 0
      ? item.mirrors
      : [{ portalId: item.portalId, xtreamSeriesId: item.xtreamSeriesId }];

    let lastErr = null;
    for (const candidate of candidates) {
      const key = `${candidate.portalId}:${candidate.xtreamSeriesId}`;
      const cached = this.seriesInfoCache.get(key);
      if (cached && Date.now() - cached.at < this.seriesInfoTtlMs) return cached.episodes;

      const portal = this.portals.get(candidate.portalId);
      if (!portal) {
        lastErr = new Error('portal missing from VOD cache');
        continue;
      }

      try {
        const info = await fetchSeriesInfo(portal, candidate.xtreamSeriesId, config);
        const rawEpisodes = flattenSeriesEpisodes(info);
        const episodes = rawEpisodes
          .map((raw) => {
            const xtreamEpisodeId = String(raw.id ?? raw.episode_id ?? '').trim();
            if (!xtreamEpisodeId) return null;
            const parsedSeason = Number.parseInt(raw.season, 10);
            const season = Number.isInteger(parsedSeason) && parsedSeason >= 0 ? parsedSeason : 1;
            const parsedEp = Number.parseInt(raw.episode_num, 10);
            const episodeNumber = Number.isInteger(parsedEp) && parsedEp >= 0 ? parsedEp : 0;
            const ext = String(raw.container_extension || 'mp4').trim().toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) || 'mp4';
            return {
              id: episodeId(candidate.portalId, candidate.xtreamSeriesId, xtreamEpisodeId, ext),
              xtreamEpisodeId,
              title: String(raw.title || raw.info?.name || `Episode ${episodeNumber}`).trim(),
              season,
              episode: episodeNumber,
              overview: String(raw.info?.plot || raw.info?.description || '').trim(),
              thumbnail: raw.info?.movie_image || null,
              released: isoFromUnix(raw.added),
              extension: ext
            };
          })
          .filter(Boolean)
          .sort((a, b) => a.season - b.season || a.episode - b.episode);

        if (episodes.length === 0 && candidates.length > 1) {
          lastErr = new Error('portal returned zero episodes');
          continue;
        }

        const now = Date.now();
        if (this.seriesInfoCache.size >= this.seriesInfoMaxEntries) {
          for (const [k, entry] of this.seriesInfoCache.entries()) {
            if (now - entry.at >= this.seriesInfoTtlMs) this.seriesInfoCache.delete(k);
          }
          while (this.seriesInfoCache.size >= this.seriesInfoMaxEntries) {
            const oldestKey = this.seriesInfoCache.keys().next().value;
            if (oldestKey === undefined) break;
            this.seriesInfoCache.delete(oldestKey);
          }
        }
        this.seriesInfoCache.set(key, { at: now, episodes });
        return episodes;
      } catch (err) {
        lastErr = err;
      }
    }

    throw lastErr || new Error('series metadata unavailable');
  }

  _vodBehaviorHints(url) {
    const ext = (String(url || '').match(/\.([a-z0-9]{2,5})(?:\?|$)/i)?.[1] || '').toLowerCase();
    // Standard MP4 and HLS playlists can play natively without forcing transcoding
    if (ext === 'mp4' || ext === 'm3u8' || ext === 'webm') {
      return {};
    }
    return { notWebReady: true };
  }

  movieStreams(item, config = null, { relayUrlFn = null } = {}) {
    const addonName = config?.addonName || 'Doc M3U IPTV';
    const baseTitle = item.year ? `${item.name} (${item.year})` : item.name;
    const mirrors = Array.isArray(item.mirrors) && item.mirrors.length > 0
      ? item.mirrors
      : [{ portalId: item.portalId, host: '', streamUrl: item.streamUrl, ext: null, kbPerSec: item.kbPerSec || 0 }];

    const out = [];
    mirrors
      .filter((m) => m && m.streamUrl)
      .forEach((mirror, idx) => {
        const ext = (mirror.ext || String(mirror.streamUrl).match(/\.([a-z0-9]{2,5})(?:\?|$)/i)?.[1] || '').toUpperCase();
        const speedLabel = mirror.kbPerSec > 0
          ? (mirror.kbPerSec >= 1024 ? `${(mirror.kbPerSec / 1024).toFixed(1)} MB/s` : `${mirror.kbPerSec} KB/s`)
          : null;
        const nameParts = [addonName, ext || 'VOD'];
        if (speedLabel) nameParts.push(speedLabel);
        const detailParts = [];
        if (mirrors.length > 1) detailParts.push(`Mirror ${idx + 1}/${mirrors.length}`);
        if (mirror.host) detailParts.push(mirror.host);
        const title = detailParts.length > 0 ? `${baseTitle}\n${detailParts.join(' • ')}` : baseTitle;
        const behaviorHints = this._vodBehaviorHints(mirror.streamUrl);
        out.push({
          name: nameParts.join(' • '),
          title,
          url: mirror.streamUrl,
          ...(Object.keys(behaviorHints).length > 0 ? { behaviorHints } : {})
        });
        if (idx === 0 && typeof relayUrlFn === 'function') {
          const relayUrl = relayUrlFn({ k: 'movie', id: item.id, m: 0 });
          if (relayUrl) {
            out.push({
              name: `${addonName} • ${ext || 'VOD'} • Relay`,
              title: `${baseTitle}\nRelayed via addon (HTTPS/headers safe)`,
              url: relayUrl,
              ...(Object.keys(behaviorHints).length > 0 ? { behaviorHints } : {})
            });
          }
        }
      });
    return out;
  }

  seriesStreams(id, config = null, { relayUrlFn = null } = {}) {
    const parsed = parseEpisodeId(id);
    if (!parsed) return [];
    const portal = this.portals.get(parsed.portalId);
    if (!portal) return [];
    const url = buildSeriesEpisodeUrl(portal.url, parsed.episodeId, parsed.extension);
    if (!url) return [];

    const show = this.series.find((item) =>
      (item.portalId === parsed.portalId && item.xtreamSeriesId === parsed.seriesId) ||
      (Array.isArray(item.mirrors) && item.mirrors.some((m) => m.portalId === parsed.portalId && m.xtreamSeriesId === parsed.seriesId))
    );
    const addonName = config?.addonName || 'Doc M3U IPTV';
    const extLabel = parsed.extension ? parsed.extension.toUpperCase() : 'Series';
    const behaviorHints = this._vodBehaviorHints(url);
    const streams = [{
      name: `${addonName} • ${extLabel}`,
      title: show?.name || 'Series episode',
      url,
      ...(Object.keys(behaviorHints).length > 0 ? { behaviorHints } : {})
    }];
    if (typeof relayUrlFn === 'function') {
      const relayUrl = relayUrlFn({ k: 'ep', id });
      if (relayUrl) {
        streams.push({
          name: `${addonName} • ${extLabel} • Relay`,
          title: `${show?.name || 'Series episode'}\nRelayed via addon (HTTPS/headers safe)`,
          url: relayUrl,
          ...(Object.keys(behaviorHints).length > 0 ? { behaviorHints } : {})
        });
      }
    }
    return streams;
  }
}
