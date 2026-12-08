import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadConfig } from '../src/config.js';
import { closePinnedAgent } from '../src/security/ssrf.js';
import { fetchPortalCatalog, parsePortalUrls } from '../src/vod/xtreamVod.js';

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
  const portalsPath = config.vodPortalsPath;
  if (!fs.existsSync(portalsPath)) {
    throw new Error(`Missing ${portalsPath}; add credentialed Xtream portal URLs (one per line) first.`);
  }

  const portals = parsePortalUrls(fs.readFileSync(portalsPath, 'utf8'));
  if (portals.length === 0) {
    throw new Error(`No credentialed Xtream portal URLs found in ${portalsPath}.`);
  }

  let previous = null;
  if (refresh && fs.existsSync(config.vodCachePath)) {
    try {
      previous = JSON.parse(fs.readFileSync(config.vodCachePath, 'utf8'));
    } catch (err) {
      throw new Error(`Existing VOD cache is not valid JSON: ${err.message}`);
    }
  }

  console.log(
    `[vod-import] ${refresh ? 'merge refresh' : 'full import'}: ` +
    `${portals.length} unique portals; concurrency=${config.vodImportConcurrency}`
  );
  const started = Date.now();
  const movieByKey = new Map();
  const seriesByKey = new Map();
  const usedPortals = new Map();
  const newMovies = [];
  const newSeries = [];

  if (previous) {
    for (const movie of Array.isArray(previous.movies) ? previous.movies : []) {
      movieByKey.set(dedupeKey('movie', movie), movie);
    }
    for (const show of Array.isArray(previous.series) ? previous.series : []) {
      seriesByKey.set(dedupeKey('series', show), show);
    }
    for (const portal of Array.isArray(previous.portals) ? previous.portals : []) {
      if (portal?.id && portal?.url) usedPortals.set(portal.id, portal);
    }
  }
  const initialMovies = movieByKey.size;
  const initialSeries = seriesByKey.size;
  const activePortalIds = new Set(portals.map((p) => p.id));

  try {
    await mapLimit(portals, config.vodImportConcurrency, async (portal, index) => {
      const fetchedAt = new Date().toISOString();
      let result;
      try {
        result = await fetchPortalCatalog(portal, config);
      } catch (err) {
        console.log(`[vod-import] ${index + 1}/${portals.length} ${portal.host}: failed (${err.message})`);
        return;
      }

      let addedMovies = 0;
      let addedSeries = 0;
      let updatedPortalRefs = 0;
      for (const movie of result.movies) {
        const key = dedupeKey('movie', movie);
        const existing = movieByKey.get(key);
        if (!existing) {
          movieByKey.set(key, movie);
          addedMovies += 1;
          if (refresh) {
            newMovies.push({
              id: movie.id,
              name: movie.name,
              group: movie.group,
              year: movie.year,
              isAdult: movie.isAdult
            });
          }
        } else if (existing.portalId !== movie.portalId && !activePortalIds.has(existing.portalId)) {
          // Rotate stale/removed portal credentials onto the fresh working portal entry
          movieByKey.set(key, movie);
          updatedPortalRefs += 1;
        }
      }
      for (const show of result.series) {
        const key = dedupeKey('series', show);
        const existing = seriesByKey.get(key);
        if (!existing) {
          seriesByKey.set(key, show);
          addedSeries += 1;
          if (refresh) {
            newSeries.push({
              id: show.id,
              name: show.name,
              group: show.group,
              year: show.year,
              isAdult: show.isAdult
            });
          }
        } else if (existing.portalId !== show.portalId && !activePortalIds.has(existing.portalId)) {
          seriesByKey.set(key, show);
          updatedPortalRefs += 1;
        }
      }
      if (addedMovies > 0 || addedSeries > 0 || updatedPortalRefs > 0 || usedPortals.has(portal.id)) {
        usedPortals.set(portal.id, { ...portal, fetchedAt });
      }

      const errors = Object.entries(result.errors)
        .filter(([, value]) => value)
        .map(([name, value]) => `${name}:${value}`)
        .join(',');
      console.log(
        `[vod-import] ${index + 1}/${portals.length} ${portal.host}: ` +
        `${result.movies.length} movies, ${result.series.length} series` +
        (addedMovies !== result.movies.length || addedSeries !== result.series.length
          ? ` (${addedMovies}/${addedSeries} new after dedupe)`
          : '') +
        (errors ? ` [${errors}]` : '')
      );
    });
  } finally {
    await closePinnedAgent().catch(() => {});
  }

  const movies = [...movieByKey.values()];
  const series = [...seriesByKey.values()];
  // Retain only portals still referenced by at least one cached movie or series
  const referencedPortalIds = new Set([
    ...movies.map((m) => m.portalId),
    ...series.map((s) => s.portalId)
  ]);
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
  console.log(
    `[vod-import] wrote ${config.vodCachePath}: ` +
    `${movies.length} movies (${adultMovies} adult), ${series.length} series (${adultSeries} adult), ` +
    `${cache.portals.length} portals with data, ` +
    (refresh ? `+${movies.length - initialMovies} movies / +${series.length - initialSeries} series new, ` : '') +
    `${Math.round((Date.now() - started) / 1000)}s`
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(`[vod-import] ${err.message}`);
    process.exitCode = 1;
  });
}
