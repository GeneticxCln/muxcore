import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadConfig } from '../src/config.js';
import { closePinnedAgent } from '../src/security/ssrf.js';
import { fetchPortalCatalog, fetchXtreamAccountInfo, parsePortalUrls, probePortalHealth } from '../src/vod/xtreamVod.js';

const MAX_MIRRORS_PER_ITEM = 4;

export function dedupeKey(kind, item) {
  const name = String(item.name || '')
    .normalize('NFKD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  const normalized = name || String(item.id || '');
  return `${kind}|${normalized}|${item.year || ''}`;
}

function extractExtension(url) {
  const match = String(url || '').match(/\.([a-z0-9]{2,5})(?:\?|$)/i);
  return match ? match[1].toLowerCase() : 'mp4';
}

function makeMovieMirror(movie, portal, kbPerSec) {
  return {
    portalId: portal.id,
    host: portal.host,
    streamUrl: movie.streamUrl,
    ext: extractExtension(movie.streamUrl),
    kbPerSec: Number.isFinite(kbPerSec) ? kbPerSec : 0
  };
}

function makeSeriesMirror(show, portal, kbPerSec) {
  return {
    portalId: portal.id,
    host: portal.host,
    xtreamSeriesId: show.xtreamSeriesId,
    kbPerSec: Number.isFinite(kbPerSec) ? kbPerSec : 0
  };
}

function mergeMovieMirrors(existing, incoming, portal, kbPerSec) {
  const mirrors = Array.isArray(existing.mirrors) && existing.mirrors.length > 0
    ? [...existing.mirrors]
    : [{ portalId: existing.portalId, host: existing.portalHost || '', streamUrl: existing.streamUrl, ext: extractExtension(existing.streamUrl), kbPerSec: existing.kbPerSec || 0 }];

  const nextMirror = makeMovieMirror(incoming, portal, kbPerSec);
  const idx = mirrors.findIndex((m) => m.portalId === portal.id || m.streamUrl === nextMirror.streamUrl);
  if (idx >= 0) {
    mirrors[idx] = nextMirror;
  } else {
    mirrors.push(nextMirror);
  }
  mirrors.sort((a, b) => (b.kbPerSec || 0) - (a.kbPerSec || 0));
  const bounded = mirrors.slice(0, MAX_MIRRORS_PER_ITEM);
  const primary = bounded[0];
  existing.mirrors = bounded;
  existing.portalId = primary.portalId;
  existing.streamUrl = primary.streamUrl;
  existing.kbPerSec = primary.kbPerSec;
  if (!existing.poster && incoming.poster) existing.poster = incoming.poster;
  if (!existing.description && incoming.description) existing.description = incoming.description;
  if (!existing.rating && incoming.rating) existing.rating = incoming.rating;
  if (!existing.imdbId && incoming.imdbId) existing.imdbId = incoming.imdbId;
  if (!existing.tmdbId && incoming.tmdbId) existing.tmdbId = incoming.tmdbId;
  if (!existing.genre && incoming.genre) existing.genre = incoming.genre;
  if (incoming.added) {
    const cur = Number.parseInt(String(existing.added || '0'), 10) || 0;
    const inc = Number.parseInt(String(incoming.added || '0'), 10) || 0;
    if (inc > cur) existing.added = incoming.added;
  }
}

function mergeSeriesMirrors(existing, incoming, portal, kbPerSec) {
  const mirrors = Array.isArray(existing.mirrors) && existing.mirrors.length > 0
    ? [...existing.mirrors]
    : [{ portalId: existing.portalId, host: existing.portalHost || '', xtreamSeriesId: existing.xtreamSeriesId, kbPerSec: existing.kbPerSec || 0 }];

  const nextMirror = makeSeriesMirror(incoming, portal, kbPerSec);
  const idx = mirrors.findIndex((m) => m.portalId === portal.id);
  if (idx >= 0) {
    mirrors[idx] = nextMirror;
  } else {
    mirrors.push(nextMirror);
  }
  mirrors.sort((a, b) => (b.kbPerSec || 0) - (a.kbPerSec || 0));
  const bounded = mirrors.slice(0, MAX_MIRRORS_PER_ITEM);
  const primary = bounded[0];
  existing.mirrors = bounded;
  existing.portalId = primary.portalId;
  existing.xtreamSeriesId = primary.xtreamSeriesId;
  existing.kbPerSec = primary.kbPerSec;
  if (!existing.poster && incoming.poster) existing.poster = incoming.poster;
  if (!existing.background && incoming.background) existing.background = incoming.background;
  if (!existing.description && incoming.description) existing.description = incoming.description;
  if (!existing.rating && incoming.rating) existing.rating = incoming.rating;
  if (!existing.imdbId && incoming.imdbId) existing.imdbId = incoming.imdbId;
  if (!existing.tmdbId && incoming.tmdbId) existing.tmdbId = incoming.tmdbId;
  if (!existing.genre && incoming.genre) existing.genre = incoming.genre;
  if (!existing.cast && incoming.cast) existing.cast = incoming.cast;
  if (!existing.director && incoming.director) existing.director = incoming.director;
  if (incoming.added) {
    const curMs = /^\d+$/.test(String(existing.added || '')) ? Number(existing.added) * 1000 : Date.parse(existing.added || '') || 0;
    const incMs = /^\d+$/.test(String(incoming.added || '')) ? Number(incoming.added) * 1000 : Date.parse(incoming.added || '') || 0;
    if (incMs > curMs) existing.added = incoming.added;
  }
}

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      results[index] = await fn(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

async function main() {
  const config = loadConfig();
  const refresh = process.argv.includes('--refresh');
  const skipHealthCheck = process.argv.includes('--skip-health-check');
  const portalsPath = config.vodPortalsPath;
  let previous = null;
  if (refresh && fs.existsSync(config.vodCachePath)) {
    try {
      previous = JSON.parse(fs.readFileSync(config.vodCachePath, 'utf8'));
    } catch (err) {
      throw new Error(`Existing VOD cache is not valid JSON: ${err.message}`);
    }
  }
  const previousHasEntries = Boolean(
    previous &&
      ((Array.isArray(previous.portals) && previous.portals.length > 0) ||
        (Array.isArray(previous.movies) && previous.movies.length > 0) ||
        (Array.isArray(previous.series) && previous.series.length > 0))
  );

  const portals = fs.existsSync(portalsPath)
    ? parsePortalUrls(fs.readFileSync(portalsPath, 'utf8'))
    : [];

  if (!fs.existsSync(portalsPath)) {
    if (refresh && !previousHasEntries) {
      console.log(`[vod-import] Skipping scheduled refresh: ${portalsPath} not configured.`);
      return;
    }
    if (!refresh) {
      throw new Error(`Missing ${portalsPath}; add credentialed Xtream portal URLs (one per line) first.`);
    }
  }

  if (portals.length === 0) {
    if (refresh && !previousHasEntries) {
      console.log(`[vod-import] Skipping scheduled refresh: no credentialed Xtream portal URLs in ${portalsPath}.`);
      return;
    }
    if (!refresh) {
      throw new Error(`No credentialed Xtream portal URLs found in ${portalsPath}.`);
    }
    console.log('[vod-import] All portals were removed; pruning stale VOD catalog entries from cache.');
  }

  console.log(
    `[vod-import] ${refresh ? 'merge refresh' : 'full import'}: ` +
    `${portals.length} unique portals; concurrency=${config.vodImportConcurrency}; ` +
    `healthCheck=${!skipHealthCheck}; minSpeed=${config.vodMinSpeedKbps} KB/s`
  );
  const started = Date.now();
  const fetchedPortals = [];
  const deadPortalIds = new Set();

  try {
    await mapLimit(portals, config.vodImportConcurrency, async (portal, index) => {
      const fetchedAt = new Date().toISOString();

      // 1. Inspect Xtream account status / expiry / max_connections before pulling huge catalogs
      let account = { available: false, active: true, maxConnections: 1, activeCons: 0, freeSlots: 1, expDate: null, status: 'unknown' };
      if (!skipHealthCheck) {
        try {
          account = await fetchXtreamAccountInfo(portal.url, config);
        } catch {
          // Some portals disable bare player_api.php; continue to catalog + stream probe
        }
        if (account.available && !account.active) {
          deadPortalIds.add(portal.id);
          console.log(`[vod-import] ${index + 1}/${portals.length} ${portal.host}: SKIPPED ACCOUNT — ${account.reason}`);
          return;
        }
      }

      let result;
      try {
        result = await fetchPortalCatalog(portal, config);
      } catch (err) {
        console.log(`[vod-import] ${index + 1}/${portals.length} ${portal.host}: fetch failed (${err.message})`);
        return;
      }

      if (result.movies.length === 0 && result.series.length === 0) {
        const errors = Object.entries(result.errors).filter(([, v]) => v).map(([k, v]) => `${k}:${v}`).join(',');
        console.log(`[vod-import] ${index + 1}/${portals.length} ${portal.host}: 0 movies, 0 series${errors ? ` [${errors}]` : ''}`);
        return;
      }

      let health = { healthy: true, kbPerSec: 0, latencyMs: null, reason: null };
      if (!skipHealthCheck && result.movies.length > 0) {
        const nonAdultSamples = result.movies.filter((m) => !m.isAdult).slice(0, 2);
        const samples = nonAdultSamples.length > 0 ? nonAdultSamples : result.movies.slice(0, 2);
        health = await probePortalHealth(portal, samples, config);
      }

      if (!health.healthy) {
        deadPortalIds.add(portal.id);
        console.log(
          `[vod-import] ${index + 1}/${portals.length} ${portal.host}: SKIPPED DEAD PORTAL ` +
          `(${result.movies.length} movies, ${result.series.length} series) — ${health.reason}`
        );
        return;
      }

      if (!skipHealthCheck && config.vodMinSpeedKbps > 0 && health.kbPerSec > 0 && health.kbPerSec < config.vodMinSpeedKbps) {
        deadPortalIds.add(portal.id);
        console.log(
          `[vod-import] ${index + 1}/${portals.length} ${portal.host}: SKIPPED SLOW PORTAL ` +
          `(${health.kbPerSec} KB/s < ${config.vodMinSpeedKbps} KB/s min; ${result.movies.length} movies)`
        );
        return;
      }

      const connSummary = account.available
        ? `, conns=${account.activeCons}/${account.maxConnections}` + (account.expDate ? `, exp=${account.expDate.slice(0, 10)}` : '')
        : '';
      console.log(
        `[vod-import] ${index + 1}/${portals.length} ${portal.host}: OK ` +
        `${result.movies.length} movies, ${result.series.length} series ` +
        `(${health.kbPerSec} KB/s${connSummary})`
      );
      fetchedPortals.push({
        portal: {
          ...portal,
          fetchedAt,
          kbPerSec: health.kbPerSec,
          maxConnections: account.maxConnections,
          activeCons: account.activeCons,
          freeSlots: account.freeSlots,
          expDate: account.expDate,
          status: account.status
        },
        result,
        kbPerSec: health.kbPerSec,
        freeSlots: account.freeSlots,
        maxConnections: account.maxConnections
      });
    });
  } finally {
    await closePinnedAgent().catch(() => {});
  }

  // Rank portals: free connection slots > multi-connection capacity > fastest throughput
  fetchedPortals.sort((a, b) =>
    ((b.freeSlots > 0 ? 1 : 0) - (a.freeSlots > 0 ? 1 : 0)) ||
    ((b.maxConnections > 1 ? 1 : 0) - (a.maxConnections > 1 ? 1 : 0)) ||
    ((b.kbPerSec || 0) - (a.kbPerSec || 0))
  );

  const movieByKey = new Map();
  const seriesByKey = new Map();
  const usedPortals = new Map();
  const newMovies = [];
  const newSeries = [];

  const configuredPortalIds = new Set(portals.map((p) => p.id));

  if (previous) {
    // Preserve previous items ONLY from portals still configured in data/portals.txt and not confirmed dead
    const keepPortal = (pid) => Boolean(pid) && configuredPortalIds.has(pid) && !deadPortalIds.has(pid);
    for (const portal of Array.isArray(previous.portals) ? previous.portals : []) {
      if (portal?.id && portal?.url && keepPortal(portal.id)) {
        usedPortals.set(portal.id, portal);
      }
    }
    for (const movie of Array.isArray(previous.movies) ? previous.movies : []) {
      const mirrors = Array.isArray(movie.mirrors)
        ? movie.mirrors.filter((m) => keepPortal(m.portalId))
        : (keepPortal(movie.portalId) ? null : []);
      if (mirrors && mirrors.length === 0) continue;
      if (mirrors && mirrors.length > 0) {
        movie.mirrors = mirrors;
        movie.portalId = mirrors[0].portalId;
        movie.streamUrl = mirrors[0].streamUrl;
      } else if (!keepPortal(movie.portalId)) {
        continue;
      }
      movieByKey.set(dedupeKey('movie', movie), movie);
    }
    for (const show of Array.isArray(previous.series) ? previous.series : []) {
      const mirrors = Array.isArray(show.mirrors)
        ? show.mirrors.filter((m) => keepPortal(m.portalId))
        : (keepPortal(show.portalId) ? null : []);
      if (mirrors && mirrors.length === 0) continue;
      if (mirrors && mirrors.length > 0) {
        show.mirrors = mirrors;
        show.portalId = mirrors[0].portalId;
        show.xtreamSeriesId = mirrors[0].xtreamSeriesId;
      } else if (!keepPortal(show.portalId)) {
        continue;
      }
      seriesByKey.set(dedupeKey('series', show), show);
    }
  }

  const initialMovies = movieByKey.size;
  const initialSeries = seriesByKey.size;

  for (const { portal, result, kbPerSec } of fetchedPortals) {
    let contributed = false;
    for (const movie of result.movies) {
      const key = dedupeKey('movie', movie);
      const existing = movieByKey.get(key);
      if (!existing) {
        movie.kbPerSec = kbPerSec;
        movie.mirrors = [makeMovieMirror(movie, portal, kbPerSec)];
        movieByKey.set(key, movie);
        contributed = true;
        if (refresh) {
          newMovies.push({
            id: movie.id,
            name: movie.name,
            group: movie.group,
            year: movie.year,
            isAdult: movie.isAdult
          });
        }
      } else {
        mergeMovieMirrors(existing, movie, portal, kbPerSec);
        contributed = true;
      }
    }
    for (const show of result.series) {
      const key = dedupeKey('series', show);
      const existing = seriesByKey.get(key);
      if (!existing) {
        show.kbPerSec = kbPerSec;
        show.mirrors = [makeSeriesMirror(show, portal, kbPerSec)];
        seriesByKey.set(key, show);
        contributed = true;
        if (refresh) {
          newSeries.push({
            id: show.id,
            name: show.name,
            group: show.group,
            year: show.year,
            isAdult: show.isAdult
          });
        }
      } else {
        mergeSeriesMirrors(existing, show, portal, kbPerSec);
        contributed = true;
      }
    }
    if (contributed) {
      usedPortals.set(portal.id, portal);
    }
  }

  const movies = [...movieByKey.values()];
  const series = [...seriesByKey.values()];
  // Retain every portal referenced by any primary or backup mirror
  const referencedPortalIds = new Set();
  for (const m of movies) {
    referencedPortalIds.add(m.portalId);
    for (const mir of m.mirrors || []) referencedPortalIds.add(mir.portalId);
  }
  for (const s of series) {
    referencedPortalIds.add(s.portalId);
    for (const mir of s.mirrors || []) referencedPortalIds.add(mir.portalId);
  }

  const cache = {
    version: 1,
    generatedAt: new Date().toISOString(),
    portals: [...usedPortals.values()].filter((p) => referencedPortalIds.has(p.id)),
    movies,
    series
  };

  fs.mkdirSync(path.dirname(config.vodCachePath), { recursive: true });
  const uniqueSuffix = `${process.pid}-${Date.now()}`;
  const tempPath = `${config.vodCachePath}.tmp-${uniqueSuffix}`;
  try {
    fs.writeFileSync(tempPath, JSON.stringify(cache), { mode: 0o600 });
    fs.chmodSync(tempPath, 0o600);
    fs.renameSync(tempPath, config.vodCachePath);
  } catch (err) {
    try {
      if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
    } catch {
      // Ignore cleanup failure
    }
    throw err;
  }

  if (refresh) {
    const reportPath = path.join(config.dataDir, 'vod-refresh-report.json');
    const report = {
      generatedAt: new Date().toISOString(),
      mode: 'merge-refresh',
      addedMovies: newMovies.length,
      addedSeries: newSeries.length,
      skippedDeadPortals: deadPortalIds.size,
      totals: {
        movies: movies.length,
        series: series.length,
        portals: cache.portals.length
      },
      newMovies,
      newSeries
    };
    const reportTempPath = `${reportPath}.tmp-${uniqueSuffix}`;
    try {
      fs.writeFileSync(reportTempPath, JSON.stringify(report, null, 2), { mode: 0o600 });
      fs.chmodSync(reportTempPath, 0o600);
      fs.renameSync(reportTempPath, reportPath);
    } catch (err) {
      try {
        if (fs.existsSync(reportTempPath)) fs.unlinkSync(reportTempPath);
      } catch {
        // Ignore cleanup failure
      }
      throw err;
    }
    console.log(`[vod-import] report ${reportPath}: +${newMovies.length} movies / +${newSeries.length} series`);
  }

  const adultMovies = movies.filter((item) => item.isAdult).length;
  const adultSeries = series.filter((item) => item.isAdult).length;
  const multiMirrorMovies = movies.filter((item) => (item.mirrors?.length || 1) > 1).length;
  console.log(
    `[vod-import] wrote ${config.vodCachePath}: ` +
    `${movies.length} movies (${adultMovies} adult, ${multiMirrorMovies} with backup mirrors), ` +
    `${series.length} series (${adultSeries} adult), ` +
    `${cache.portals.length} healthy portals (${deadPortalIds.size} dead skipped), ` +
    (refresh ? `+${movies.length - initialMovies} movies / +${series.length - initialSeries} series net, ` : '') +
    `${Math.round((Date.now() - started) / 1000)}s`
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(`[vod-import] ${err.message}`);
    process.exitCode = 1;
  });
}
