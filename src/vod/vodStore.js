import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { safeHttpRequest } from '../security/ssrf.js';
import { readBoundedBody } from '../checker/httpStages.js';
import {
  buildSeriesEpisodeUrl,
  episodeId,
  fetchSeriesInfo,
  flattenSeriesEpisodes,
  parseEpisodeId
} from './xtreamVod.js';

const VOD_INDEX_SCHEMA_VERSION = '2';

const VOD_INDEX_SQL = `
CREATE TABLE IF NOT EXISTS vod_meta (
  key TEXT PRIMARY KEY,
  value TEXT
);
CREATE TABLE IF NOT EXISTS vod_portals (
  id TEXT PRIMARY KEY,
  host TEXT,
  url TEXT NOT NULL,
  kb_per_sec INTEGER,
  max_connections INTEGER,
  active_cons INTEGER,
  exp_date TEXT,
  status TEXT
);
CREATE TABLE IF NOT EXISTS vod_items (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  is_adult INTEGER NOT NULL,
  portal_id TEXT,
  xtream_series_id TEXT,
  name TEXT NOT NULL,
  group_name TEXT,
  year INTEGER,
  rating REAL,
  imdb_id TEXT,
  norm_title TEXT,
  poster TEXT,
  search_text TEXT NOT NULL,
  json_payload TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_vod_kind_adult_name
  ON vod_items(kind, is_adult, name COLLATE NOCASE, id);
CREATE INDEX IF NOT EXISTS idx_vod_kind_adult_genre
  ON vod_items(kind, is_adult, group_name, name COLLATE NOCASE, id);
CREATE INDEX IF NOT EXISTS idx_vod_imdb
  ON vod_items(kind, imdb_id);
CREATE INDEX IF NOT EXISTS idx_vod_norm_title
  ON vod_items(kind, norm_title, year);
CREATE INDEX IF NOT EXISTS idx_vod_series_lookup
  ON vod_items(kind, portal_id, xtream_series_id);
CREATE TABLE IF NOT EXISTS vod_series_mirrors (
  portal_id TEXT NOT NULL,
  xtream_series_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  PRIMARY KEY (portal_id, xtream_series_id)
);
CREATE VIRTUAL TABLE IF NOT EXISTS vod_fts USING fts5(
  id UNINDEXED,
  search_text,
  tokenize='unicode61 remove_diacritics 2'
);
`;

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

function buildItemSearchText(item) {
  return [item.name, item.group, item.genre, item.year, item.director, item.cast, item.imdbId]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

function buildFtsQuery(needle) {
  const tokens = String(needle || '')
    .normalize('NFKD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length > 0);
  if (tokens.length === 0) return null;
  return tokens.map((t) => `"${t.replace(/"/g, '""')}"*`).join(' ');
}

function escapeLike(value) {
  return String(value || '').replace(/[\\%_]/g, (c) => `\\${c}`);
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
 * High-speed read-only view over the imported Xtream VOD cache.
 * When backed by a file on disk, automatically builds and queries a persistent
 * SQLite + FTS5 index (`vod-index.sqlite`) so restarts skip parsing the 60 MB
 * JSON cache (~20ms boot, ~80% lower RAM) while supporting instant ranked search.
 */
export class VodStore {
  constructor({ cachePath, indexDbPath = null, includeLanguages = [], excludeLanguages = [] } = {}) {
    this.cachePath = cachePath || null;
    this.indexDbPath = indexDbPath || (this.cachePath ? path.join(path.dirname(this.cachePath), 'vod-index.sqlite') : null);
    this.includeLanguages = Array.isArray(includeLanguages) ? includeLanguages : [];
    this.excludeLanguages = Array.isArray(excludeLanguages) ? excludeLanguages : [];
    this.portals = new Map();
    this.movies = [];
    this.series = [];
    this.loaded = false;
    this.generatedAt = null;
    this.lastLoadedAt = null;
    this.seriesInfoCache = new Map();
    this.seriesInfoTtlMs = 10 * 60 * 1000;
    this.seriesInfoMaxEntries = 500;
    this.cinemetaCache = new Map();
    this.cinemetaTtlMs = 24 * 60 * 60 * 1000;
    this._seriesInFlight = new Map();
    this._cinemetaInFlight = new Map();
    this._index = null;
    this._sqliteDb = null;
    this._sqliteReady = false;
    this._cachedCounts = null;
    this._cachedGenres = null;
  }

  _useSqlite() {
    // If a test or caller manually populated this.movies/this.series in memory, honor the arrays.
    if (this.movies.length > 0 || this.series.length > 0) return false;
    return Boolean(this._sqliteDb && this._sqliteReady);
  }

  _openIndexDb() {
    if (!this.indexDbPath) return null;
    if (this._sqliteDb) return this._sqliteDb;
    try {
      if (this.indexDbPath !== ':memory:') {
        fs.mkdirSync(path.dirname(this.indexDbPath), { recursive: true });
      }
      const db = new DatabaseSync(this.indexDbPath);
      db.exec('PRAGMA journal_mode = WAL;');
      db.exec('PRAGMA synchronous = NORMAL;');
      db.exec('PRAGMA busy_timeout = 5000;');
      db.exec(VOD_INDEX_SQL);
      this._sqliteDb = db;
      return db;
    } catch (err) {
      console.warn(`[vod] Could not open SQLite VOD index (${err.message}); falling back to in-memory index`);
      this._sqliteDb = null;
      return null;
    }
  }

  _closeIndexDb() {
    if (this._sqliteDb) {
      try {
        this._sqliteDb.close();
      } catch {
        // Ignore close errors
      }
      this._sqliteDb = null;
      this._sqliteReady = false;
    }
  }

  close() {
    this._closeIndexDb();
  }

  _filterSignature() {
    return `${VOD_INDEX_SCHEMA_VERSION}|${this.includeLanguages.join(',')}|${this.excludeLanguages.join(',')}`;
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

  _hydrateMetadataFromSqlite(db) {
    const portalRows = db.prepare(`SELECT * FROM vod_portals`).all();
    this.portals = new Map(
      portalRows.map((r) => [
        r.id,
        {
          id: r.id,
          host: r.host,
          url: r.url,
          kbPerSec: r.kb_per_sec,
          maxConnections: r.max_connections,
          activeCons: r.active_cons,
          expDate: r.exp_date,
          status: r.status
        }
      ])
    );

    const genRow = db.prepare(`SELECT value FROM vod_meta WHERE key = 'generatedAt'`).get();
    this.generatedAt = genRow?.value || null;

    const countRows = db.prepare(`
      SELECT kind, is_adult, COUNT(*) AS c FROM vod_items GROUP BY kind, is_adult
    `).all();
    const counts = { movies: 0, series: 0, adultMovies: 0, adultSeries: 0, portals: this.portals.size };
    for (const r of countRows) {
      if (r.kind === 'movie') {
        counts.movies += r.c;
        if (r.is_adult === 1) counts.adultMovies += r.c;
      } else if (r.kind === 'series') {
        counts.series += r.c;
        if (r.is_adult === 1) counts.adultSeries += r.c;
      }
    }
    this._cachedCounts = counts;

    const genreRows = db.prepare(`
      SELECT kind, is_adult, group_name, COUNT(*) AS c
      FROM vod_items
      WHERE group_name IS NOT NULL AND group_name != ''
      GROUP BY kind, is_adult, group_name
    `).all();
    const genreMap = {
      'movie:0': [],
      'movie:1': [],
      'series:0': [],
      'series:1': []
    };
    for (const r of genreRows) {
      const k = `${r.kind}:${r.is_adult}`;
      if (genreMap[k]) genreMap[k].push({ genre: r.group_name, count: r.c });
    }
    this._cachedGenres = {};
    for (const [k, list] of Object.entries(genreMap)) {
      this._cachedGenres[k] = {
        alpha: list.map((x) => x.genre).sort((a, b) => a.localeCompare(b)),
        top: [...list].sort((a, b) => b.count - a.count || a.genre.localeCompare(b.genre))
      };
    }
  }

  _rebuildSqliteIndex(db, parsed, signature) {
    const portals = (Array.isArray(parsed.portals) ? parsed.portals : []).filter((p) => p && p.id && p.url);
    const movies = (Array.isArray(parsed.movies) ? parsed.movies : []).filter((item) => this._passesLanguageFilter(item));
    const series = (Array.isArray(parsed.series) ? parsed.series : []).filter((item) => this._passesLanguageFilter(item));

    const insertPortal = db.prepare(`
      INSERT INTO vod_portals (id, host, url, kb_per_sec, max_connections, active_cons, exp_date, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertItem = db.prepare(`
      INSERT OR REPLACE INTO vod_items (
        id, kind, is_adult, portal_id, xtream_series_id, name, group_name,
        year, rating, imdb_id, norm_title, poster, search_text, json_payload
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertFts = db.prepare(`INSERT INTO vod_fts (id, search_text) VALUES (?, ?)`);
    const insertSeriesMirror = db.prepare(`
      INSERT OR IGNORE INTO vod_series_mirrors (portal_id, xtream_series_id, item_id) VALUES (?, ?, ?)
    `);
    const setMeta = db.prepare(`
      INSERT INTO vod_meta (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `);

    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec('DELETE FROM vod_portals');
      db.exec('DELETE FROM vod_items');
      db.exec('DELETE FROM vod_series_mirrors');
      db.exec('DELETE FROM vod_fts');

      for (const p of portals) {
        insertPortal.run(
          p.id,
          p.host || null,
          p.url,
          p.kbPerSec ?? null,
          p.maxConnections ?? null,
          p.activeCons ?? null,
          p.expDate ?? null,
          p.status ?? null
        );
      }

      const writeItems = (items, kind) => {
        for (const item of items) {
          const searchText = buildItemSearchText(item);
          const normTitle = normalizeMatchTitle(item.name);
          insertItem.run(
            item.id,
            kind,
            item.isAdult ? 1 : 0,
            item.portalId || null,
            item.xtreamSeriesId != null ? String(item.xtreamSeriesId) : null,
            item.name || '',
            item.group || null,
            item.year ?? null,
            item.rating ?? null,
            item.imdbId ? String(item.imdbId).toLowerCase() : null,
            normTitle || null,
            item.poster || null,
            searchText,
            JSON.stringify(item)
          );
          insertFts.run(item.id, searchText);

          if (kind === 'series') {
            if (item.portalId && item.xtreamSeriesId != null) {
              insertSeriesMirror.run(item.portalId, String(item.xtreamSeriesId), item.id);
            }
            if (Array.isArray(item.mirrors)) {
              for (const m of item.mirrors) {
                if (m?.portalId && m.xtreamSeriesId != null) {
                  insertSeriesMirror.run(m.portalId, String(m.xtreamSeriesId), item.id);
                }
              }
            }
          }
        }
      };

      writeItems(movies, 'movie');
      writeItems(series, 'series');

      setMeta.run('signature', signature);
      setMeta.run('generatedAt', parsed.generatedAt || '');
      db.exec('COMMIT');
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch { /* ignore */ }
      throw err;
    }

    this._hydrateMetadataFromSqlite(db);
    this._sqliteReady = true;
    // Free the large JS arrays so V8 reclaims heap immediately
    this.movies = [];
    this.series = [];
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
      const bySeriesKey = new Map();
      const regular = [];
      const adult = [];
      const searchText = new Map();

      for (const item of items) {
        if (!this._passesLanguageFilter(item)) continue;
        byId.set(item.id, item);
        if (item.imdbId && !byImdb.has(item.imdbId)) {
          byImdb.set(String(item.imdbId).toLowerCase(), item);
        }
        const normTitle = normalizeMatchTitle(item.name);
        if (normTitle) {
          if (item.year) {
            const tyKey = `${normTitle}|${item.year}`;
            if (!byTitleYear.has(tyKey)) byTitleYear.set(tyKey, item);
          }
          if (!byTitle.has(normTitle)) byTitle.set(normTitle, item);
        }
        if (item.portalId && item.xtreamSeriesId != null) {
          bySeriesKey.set(`${item.portalId}:${item.xtreamSeriesId}`, item);
        }
        if (Array.isArray(item.mirrors)) {
          for (const m of item.mirrors) {
            if (m?.portalId && m.xtreamSeriesId != null) {
              bySeriesKey.set(`${m.portalId}:${m.xtreamSeriesId}`, item);
            }
          }
        }
        if (item.isAdult) adult.push(item);
        else regular.push(item);
        searchText.set(item.id, buildItemSearchText(item));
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
        bySeriesKey,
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
        this._sqliteReady = false;
        this._cachedCounts = null;
        this._cachedGenres = null;
        this._rebuildIndex();
      }
      return { ok: true, empty: true, counts: this.counts() };
    }

    try {
      const stat = fs.statSync(this.cachePath);
      const signature = `${stat.size}:${Math.trunc(stat.mtimeMs)}:${this._filterSignature()}`;
      const db = this._openIndexDb();

      // Fast path: if vod-index.sqlite already matches vod-cache.json, skip parsing the 60 MB JSON!
      if (db) {
        const storedSig = db.prepare(`SELECT value FROM vod_meta WHERE key = 'signature'`).get()?.value;
        if (storedSig === signature) {
          this._hydrateMetadataFromSqlite(db);
          this._sqliteReady = true;
          this.movies = [];
          this.series = [];
          this.seriesInfoCache.clear();
          this.lastLoadedAt = new Date().toISOString();
          this.loaded = true;
          return { ok: true, fromIndex: true, counts: this.counts() };
        }
      }

      const parsed = JSON.parse(fs.readFileSync(this.cachePath, 'utf8'));
      if (db) {
        this._rebuildSqliteIndex(db, parsed, signature);
        this.seriesInfoCache.clear();
        this.lastLoadedAt = new Date().toISOString();
        this.loaded = true;
        return { ok: true, rebuiltIndex: true, counts: this.counts() };
      }

      // In-memory fallback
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
    if (this._useSqlite()) {
      const c = this._cachedCounts || this.counts();
      return c.movies > 0 || c.series > 0;
    }
    return this.movies.length > 0 || this.series.length > 0;
  }

  counts() {
    if (this._useSqlite() && this._cachedCounts) {
      return { ...this._cachedCounts };
    }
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
    if (this._useSqlite() && this._cachedGenres) {
      const entry = this._cachedGenres[`${kind}:${adult ? 1 : 0}`];
      return entry ? entry.top.slice(0, limit) : [];
    }
    const idx = this._ensureIndex();
    const kindIdx = idx[kind];
    if (!kindIdx) return [];
    const bucket = adult ? kindIdx.adult : kindIdx.regular;
    return bucket.topGenres.slice(0, limit);
  }

  genres(kind, { adult = false } = {}) {
    if (this._useSqlite() && this._cachedGenres) {
      const entry = this._cachedGenres[`${kind}:${adult ? 1 : 0}`];
      return entry ? entry.alpha : [];
    }
    const idx = this._ensureIndex();
    const kindIdx = idx[kind];
    if (!kindIdx) return [];
    return (adult ? kindIdx.adult : kindIdx.regular).genres;
  }

  query(kind, { adult = false, genre = null, search = null, skip = 0, limit = 100 } = {}) {
    const safeSkip = Math.max(0, Number.parseInt(skip, 10) || 0);
    const safeLimit = Math.max(1, Math.min(200, Number.parseInt(limit, 10) || 100));
    const needle = String(search || '').trim().toLowerCase();

    if (this._useSqlite()) {
      const db = this._sqliteDb;
      const isAdultInt = adult ? 1 : 0;

      if (!needle) {
        const where = genre ? `WHERE kind = ? AND is_adult = ? AND group_name = ?` : `WHERE kind = ? AND is_adult = ?`;
        const params = genre ? [kind, isAdultInt, genre] : [kind, isAdultInt];
        const total = db.prepare(`SELECT COUNT(*) AS c FROM vod_items ${where}`).get(...params).c;
        const rows = db.prepare(`
          SELECT json_payload FROM vod_items ${where}
          ORDER BY name COLLATE NOCASE ASC, id ASC
          LIMIT ? OFFSET ?
        `).all(...params, safeLimit, safeSkip);
        return { total, items: rows.map((r) => JSON.parse(r.json_payload)) };
      }

      const ftsExpr = buildFtsQuery(needle);
      if (ftsExpr) {
        try {
          const genreClause = genre ? ` AND vi.group_name = ?` : '';
          const params = genre ? [ftsExpr, kind, isAdultInt, genre] : [ftsExpr, kind, isAdultInt];
          const total = db.prepare(`
            SELECT COUNT(*) AS c
            FROM vod_fts f
            JOIN vod_items vi ON vi.id = f.id
            WHERE vod_fts MATCH ? AND vi.kind = ? AND vi.is_adult = ?${genreClause}
          `).get(...params).c;

          const rows = db.prepare(`
            SELECT vi.json_payload
            FROM vod_fts f
            JOIN vod_items vi ON vi.id = f.id
            WHERE vod_fts MATCH ? AND vi.kind = ? AND vi.is_adult = ?${genreClause}
            ORDER BY bm25(vod_fts), vi.name COLLATE NOCASE ASC, vi.id ASC
            LIMIT ? OFFSET ?
          `).all(...params, safeLimit, safeSkip);
          return { total, items: rows.map((r) => JSON.parse(r.json_payload)) };
        } catch {
          // Fall through to LIKE if FTS syntax rejects exotic characters
        }
      }

      const likePattern = `%${escapeLike(needle)}%`;
      const where = genre
        ? `WHERE kind = ? AND is_adult = ? AND group_name = ? AND search_text LIKE ? ESCAPE '\\'`
        : `WHERE kind = ? AND is_adult = ? AND search_text LIKE ? ESCAPE '\\'`;
      const params = genre ? [kind, isAdultInt, genre, likePattern] : [kind, isAdultInt, likePattern];
      const total = db.prepare(`SELECT COUNT(*) AS c FROM vod_items ${where}`).get(...params).c;
      const rows = db.prepare(`
        SELECT json_payload FROM vod_items ${where}
        ORDER BY name COLLATE NOCASE ASC, id ASC
        LIMIT ? OFFSET ?
      `).all(...params, safeLimit, safeSkip);
      return { total, items: rows.map((r) => JSON.parse(r.json_payload)) };
    }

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

  /**
   * Fast lightweight projection for local Xtream Codes API (`get_vod_streams`, `get_series`).
   * Uses indexed SQLite columns directly without parsing 80k full JSON blobs.
   */
  listForXtream(kind, { category = null } = {}) {
    if (this._useSqlite()) {
      const db = this._sqliteDb;
      const where = category ? `WHERE kind = ? AND group_name = ?` : `WHERE kind = ?`;
      const params = category ? [kind, category] : [kind];
      const rows = db.prepare(`
        SELECT rowid AS num_id, id, name, group_name, is_adult, year, rating, imdb_id, poster,
               json_extract(json_payload, '$.streamUrl') AS stream_url,
               json_extract(json_payload, '$.description') AS description,
               json_extract(json_payload, '$.cast') AS cast_names,
               json_extract(json_payload, '$.director') AS director,
               json_extract(json_payload, '$.background') AS background
        FROM vod_items
        ${where}
        ORDER BY is_adult ASC, name COLLATE NOCASE ASC, rowid ASC
      `).all(...params);
      return rows.map((r) => ({
        numId: Number(r.num_id),
        id: r.id,
        name: r.name,
        group: r.group_name || (r.is_adult ? '18+ Adult' : 'General'),
        isAdult: r.is_adult === 1,
        year: r.year,
        rating: r.rating,
        imdbId: r.imdb_id,
        poster: r.poster,
        streamUrl: r.stream_url,
        description: r.description || '',
        cast: r.cast_names || '',
        director: r.director || '',
        background: r.background || null
      }));
    }

    const idx = this._ensureIndex()[kind];
    if (!idx) return [];
    const combined = [...idx.regular.all, ...idx.adult.all].map((item, i) => ({ item, numId: i + 1 }));
    const filtered = category
      ? combined.filter(({ item }) => (item.group || (item.isAdult ? '18+ Adult' : 'General')) === category)
      : combined;
    return filtered.map(({ item, numId }) => ({
      numId,
      id: item.id,
      name: item.name,
      group: item.group || (item.isAdult ? '18+ Adult' : 'General'),
      isAdult: Boolean(item.isAdult),
      year: item.year || null,
      rating: item.rating || null,
      imdbId: item.imdbId || null,
      poster: item.poster || null,
      streamUrl: item.streamUrl || null,
      description: item.description || '',
      cast: item.cast || '',
      director: item.director || '',
      background: item.background || null
    }));
  }

  getItemByNumId(kind, numId) {
    const n = Number.parseInt(numId, 10);
    if (!Number.isInteger(n) || n <= 0) return null;
    if (this._useSqlite()) {
      const row = this._sqliteDb.prepare(`SELECT json_payload FROM vod_items WHERE rowid = ? AND kind = ?`).get(n, kind);
      return row ? JSON.parse(row.json_payload) : null;
    }
    const idx = this._ensureIndex()[kind];
    if (!idx) return null;
    const combined = [...idx.regular.all, ...idx.adult.all];
    return combined[n - 1] || null;
  }

  getMovie(id) {
    if (this._useSqlite()) {
      const row = this._sqliteDb.prepare(`SELECT json_payload FROM vod_items WHERE id = ? AND kind = 'movie'`).get(id);
      return row ? JSON.parse(row.json_payload) : null;
    }
    return this._ensureIndex().movie.byId.get(id) || null;
  }

  getSeries(id) {
    if (this._useSqlite()) {
      const row = this._sqliteDb.prepare(`SELECT json_payload FROM vod_items WHERE id = ? AND kind = 'series'`).get(id);
      return row ? JSON.parse(row.json_payload) : null;
    }
    return this._ensureIndex().series.byId.get(id) || null;
  }

  getMovieByImdb(imdbId) {
    const clean = String(imdbId || '').toLowerCase();
    if (this._useSqlite()) {
      const row = this._sqliteDb.prepare(`SELECT json_payload FROM vod_items WHERE kind = 'movie' AND imdb_id = ? LIMIT 1`).get(clean);
      return row ? JSON.parse(row.json_payload) : null;
    }
    return this._ensureIndex().movie.byImdb.get(clean) || null;
  }

  getSeriesByImdb(imdbId) {
    const clean = String(imdbId || '').toLowerCase();
    if (this._useSqlite()) {
      const row = this._sqliteDb.prepare(`SELECT json_payload FROM vod_items WHERE kind = 'series' AND imdb_id = ? LIMIT 1`).get(clean);
      return row ? JSON.parse(row.json_payload) : null;
    }
    return this._ensureIndex().series.byImdb.get(clean) || null;
  }

  findByTitleYear(kind, title, year = null) {
    const norm = normalizeMatchTitle(title);
    if (!norm) return null;

    if (this._useSqlite()) {
      const db = this._sqliteDb;
      if (year) {
        const y = Number(year);
        for (const candidateYear of [y, y - 1, y + 1]) {
          const row = db.prepare(`SELECT json_payload FROM vod_items WHERE kind = ? AND norm_title = ? AND year = ? LIMIT 1`).get(kind, norm, candidateYear);
          if (row) return JSON.parse(row.json_payload);
        }
      }
      const fallback = db.prepare(`SELECT json_payload FROM vod_items WHERE kind = ? AND norm_title = ? LIMIT 1`).get(kind, norm);
      return fallback ? JSON.parse(fallback.json_payload) : null;
    }

    const idx = this._ensureIndex()[kind];
    if (!idx) return null;
    if (year) {
      const exact = idx.byTitleYear.get(`${norm}|${year}`);
      if (exact) return exact;
      const prev = idx.byTitleYear.get(`${norm}|${Number(year) - 1}`);
      if (prev) return prev;
      const next = idx.byTitleYear.get(`${norm}|${Number(year) + 1}`);
      if (next) return next;
    }
    return idx.byTitle.get(norm) || null;
  }

  _findSeriesByPortalId(portalId, xtreamSeriesId) {
    if (this._useSqlite()) {
      const row = this._sqliteDb.prepare(`
        SELECT vi.name
        FROM vod_series_mirrors m
        JOIN vod_items vi ON vi.id = m.item_id
        WHERE m.portal_id = ? AND m.xtream_series_id = ?
        LIMIT 1
      `).get(portalId, String(xtreamSeriesId));
      return row ? { name: row.name } : null;
    }
    return this._ensureIndex().series.bySeriesKey.get(`${portalId}:${xtreamSeriesId}`) || null;
  }

  async _lookupCinemeta(type, imdbId, config) {
    const key = `${type}:${imdbId}`;
    const now = Date.now();
    const cached = this.cinemetaCache.get(key);
    if (cached && now - cached.at < this.cinemetaTtlMs) return cached.meta;

    // Coalesce concurrent duplicate Cinemeta lookups into a single upstream request
    if (this._cinemetaInFlight.has(key)) {
      return this._cinemetaInFlight.get(key);
    }

    const promise = (async () => {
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
      this.cinemetaCache.set(key, { at: Date.now(), meta });
      return meta;
    })().finally(() => {
      this._cinemetaInFlight.delete(key);
    });

    this._cinemetaInFlight.set(key, promise);
    return promise;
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
    const inFlightKey = item.id;
    if (this._seriesInFlight.has(inFlightKey)) {
      return this._seriesInFlight.get(inFlightKey);
    }

    const promise = (async () => {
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
    })().finally(() => {
      this._seriesInFlight.delete(inFlightKey);
    });

    this._seriesInFlight.set(inFlightKey, promise);
    return promise;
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

    const show = this._findSeriesByPortalId(parsed.portalId, parsed.seriesId);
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
