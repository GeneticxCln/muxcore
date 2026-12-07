import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { fetchPortalCatalog, parsePortalUrls } from '../src/vod/xtreamVod.js';

function dedupeKey(kind, item) {
  const name = String(item.name || '')
    .normalize('NFKD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  return `${kind}|${name}|${item.year || ''}`;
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
    for (const movie of result.movies) {
      const key = dedupeKey('movie', movie);
      if (!movieByKey.has(key)) {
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
      }
    }
    for (const show of result.series) {
      const key = dedupeKey('series', show);
      if (!seriesByKey.has(key)) {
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
      }
    }
    if (addedMovies > 0 || addedSeries > 0) {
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

  const movies = [...movieByKey.values()];
  const series = [...seriesByKey.values()];
  const cache = {
    version: 1,
    generatedAt: new Date().toISOString(),
    portals: [...usedPortals.values()],
    movies,
    series
  };

  fs.mkdirSync(path.dirname(config.vodCachePath), { recursive: true });
  const tempPath = `${config.vodCachePath}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify(cache), { mode: 0o600 });
  fs.renameSync(tempPath, config.vodCachePath);
  fs.chmodSync(config.vodCachePath, 0o600);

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
        portals: usedPortals.size
      },
      newMovies,
      newSeries
    };
    const reportTempPath = `${reportPath}.tmp`;
    fs.writeFileSync(reportTempPath, JSON.stringify(report, null, 2), { mode: 0o600 });
    fs.renameSync(reportTempPath, reportPath);
    fs.chmodSync(reportPath, 0o600);
    console.log(`[vod-import] report ${reportPath}: +${newMovies.length} movies / +${newSeries.length} series`);
  }

  const adultMovies = movies.filter((item) => item.isAdult).length;
  const adultSeries = series.filter((item) => item.isAdult).length;
  console.log(
    `[vod-import] wrote ${config.vodCachePath}: ` +
    `${movies.length} movies (${adultMovies} adult), ${series.length} series (${adultSeries} adult), ` +
    `${usedPortals.size} portals with data, ` +
    (refresh ? `+${movies.length - initialMovies} movies / +${series.length - initialSeries} series new, ` : '') +
    `${Math.round((Date.now() - started) / 1000)}s`
  );
}

main().catch((err) => {
  console.error(`[vod-import] ${err.message}`);
  process.exitCode = 1;
});
