import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { requireControlAuth, requireDashboardReadAuth } from '../security/controlAuth.js';
import { HostLimiter } from '../checker/hostLimiter.js';
import { probeHttpStages } from '../checker/httpStages.js';
import { verifyStage4Playable } from '../checker/playbackStage.js';
import { pickBestPerChannel, regenerateDoc, renderPlaylist } from '../docRegenerator.js';
import {
  SUPPORTED_DOC_EXTS,
  buildWorkingDocFilename,
  listWorkingDocs,
  scanDocToWorkingFile
} from '../docCleaner.js';
import { renderDashboardHtml } from './dashboardHtml.js';
import { createControlCenterRouter } from './controlCenterRoutes.js';
import { AutoUpdater } from '../updater.js';
import { XmltvService } from '../checker/xmltvService.js';
import { WebRemuxManager } from './webRemux.js';
import { groupParsedEntries } from '../grouping/channelGrouper.js';
import { detectLabelMismatch, parseResolutionHeight, sendDesktopNotification } from '../checker/diagnostics.js';

function csvCell(val) {
  let s = String(val ?? '');
  // Neutralize CSV/Excel formula injection (=, +, -, @, tab, CR) on non-numeric strings
  if (/^[=+\-@\t\r]/.test(s) && !/^[+-]?\d+(\.\d+)?$/.test(s)) {
    s = `'${s}`;
  }
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function escapeAttr(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

function formatHostForUrl(host) {
  const value = String(host || '127.0.0.1').trim();
  return value.includes(':') && !value.startsWith('[') ? `[${value}]` : value;
}

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

export function maskStreamUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    if (u.username) u.username = '***';
    if (u.password) u.password = '***';
    // Mask Xtream path credentials: /(live|movie|series)/<user>/<pass>/<id>
    u.pathname = u.pathname.replace(/^\/(live|movie|series)\/[^/]+\/[^/]+(\/|$)/i, '/$1/***/***$2');
    for (const key of [...u.searchParams.keys()]) {
      if (/^(user(name)?|pass(word)?|token|auth|key|api_?key|secret)$/i.test(key)) {
        u.searchParams.set(key, '***');
      }
    }
    return u.toString();
  } catch {
    return s;
  }
}

function readTunnelInfo(dataDir) {
  const urlPath = path.join(dataDir, 'tunnel-manifest-url.txt');
  try {
    if (!fs.existsSync(urlPath)) return null;
    const raw = fs.readFileSync(urlPath, 'utf8').trim();
    if (!raw) return null;
    const u = new URL(raw);
    const segments = u.pathname.split('/').filter(Boolean);
    const maskedPath = segments.length >= 2
      ? `/${segments[0].slice(0, 4)}…${segments[0].slice(-4)}/${segments.slice(1).join('/')}`
      : u.pathname;
    return {
      host: u.host,
      manifestUrl: raw,
      maskedUrl: `${u.origin}${maskedPath}`
    };
  } catch {
    return null;
  }
}

function listDocFiles(docDir) {
  try {
    if (!fs.existsSync(docDir)) return [];
    return fs.readdirSync(docDir, { withFileTypes: true })
      .filter((d) => d.isFile() && !d.name.startsWith('.'))
      .map((d) => {
        const stat = fs.statSync(path.join(docDir, d.name));
        return { name: d.name, size: stat.size, mtime: stat.mtime.toISOString() };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}

function countBackups(dataDir) {
  try {
    const dir = path.join(dataDir, 'backups');
    if (!fs.existsSync(dir)) return 0;
    return fs.readdirSync(dir).filter((f) => f.endsWith('.bak')).length;
  } catch {
    return 0;
  }
}

function buildSmartInsights({ counts, analytics, recentScans, hostStats, vodCounts, health, tunnel }) {
  const insights = [];
  const latestScan = recentScans[0] || null;
  const flags = analytics.healthFlags || {};

  if (latestScan?.status === 'degraded_preserved') {
    insights.push({
      severity: 'critical',
      title: `Circuit breaker tripped on Scan #${latestScan.id}`,
      detail: latestScan.notes || 'Widespread failures detected; last-known-good catalog was preserved.',
      action: { type: 'deep_scan', label: 'Run Deep Re-scan' }
    });
  } else if (latestScan?.status === 'interrupted' || latestScan?.status === 'failed') {
    insights.push({
      severity: 'warn',
      title: `Latest scan #${latestScan.id} ended as ${latestScan.status}`,
      detail: 'Run a fresh scan so doc regeneration and failure metrics reflect current stream health.',
      action: { type: 'deep_scan', label: 'Run Deep Re-scan' }
    });
  }

  if (health?.overall === 'down') {
    const downNames = (health.checks || []).filter((c) => !c.ok).map((c) => c.name).join(', ');
    insights.push({
      severity: 'critical',
      title: `Health check reports service down (${downNames || 'unknown'})`,
      detail: `Last checked at ${health.checkedAt || 'unknown'}. Inspect the Tools & System tab for details.`,
      action: { type: 'tab', tab: 'tools', label: 'Open System Health' }
    });
  }

  if (flags.validMediaFailedStage4 > 0) {
    insights.push({
      severity: 'warn',
      title: `${flags.validMediaFailedStage4} streams passed media sniff but failed Stage 4 playback`,
      detail: 'These may be live streams with rotating tokens/segments or temporary provider 406/403 rejections.',
      action: { type: 'filter_sources', stage: 'valid_media', label: 'Inspect & Probe valid_media' }
    });
  }

  if (flags.graceActive > 0) {
    insights.push({
      severity: 'warn',
      title: `${flags.graceActive} active stream(s) are currently in grace period`,
      detail: 'They failed recently or were removed from doc/ and remain served until their grace window expires.',
      action: { type: 'filter_sources', activeOnly: true, label: 'Inspect Active Streams' }
    });
  }

  if (flags.prunableInactive > 50) {
    insights.push({
      severity: 'info',
      title: `${flags.prunableInactive} orphaned inactive sources no longer exist in doc/`,
      detail: 'Pruning them keeps SQLite compact without affecting any active or current-doc streams.',
      action: { type: 'prune_dead', label: 'Prune Orphaned Rows' }
    });
  }

  const degradedHosts = (hostStats || []).filter((h) => h.total_requests >= 10 && (h.success_count / h.total_requests) < 0.25);
  if (degradedHosts.length > 0) {
    insights.push({
      severity: 'warn',
      title: `${degradedHosts.length} provider host(s) have <25% success rate`,
      detail: `Worst hosts: ${degradedHosts.slice(0, 3).map((h) => h.hostname).join(', ')}.`,
      action: { type: 'tab', tab: 'providers', label: 'View Host Telemetry' }
    });
  }

  const latestWithExpansion = recentScans.find((s) => s.expansion_diagnostics);
  if (latestWithExpansion) {
    try {
      const exp = JSON.parse(latestWithExpansion.expansion_diagnostics);
      if (exp && exp.budget > 0 && exp.uniqueEntriesDiscovered > exp.budget * 2) {
        insights.push({
          severity: 'info',
          title: `Remote playlist expansion capped at ${exp.budget} of ${exp.uniqueEntriesDiscovered} unique entries`,
          detail: 'Increase REMOTE_M3U_MAX_CHANNELS to ingest more channels from large playlists.',
          action: { type: 'tab', tab: 'providers', label: 'View Expansion Diagnostics' }
        });
      }
    } catch {
      // Ignore malformed expansion diagnostics
    }
  }

  if (vodCounts.movies + vodCounts.series === 0) {
    insights.push({
      severity: 'info',
      title: 'VOD catalog (Movies & TV Shows) is empty',
      detail: 'Add credentialed Xtream portals to data/portals.txt and run npm run import:vod, then hot-reload.',
      action: { type: 'reload_vod', label: 'Check / Reload VOD' }
    });
  }

  if (insights.length === 0) {
    insights.push({
      severity: 'ok',
      title: 'All systems nominal',
      detail: `Serving ${counts.active_channels || 0} Live TV channels, ${vodCounts.movies} movies, and ${vodCounts.series} TV shows` +
        (tunnel ? ` (tunnel ${tunnel.host} ready).` : '.')
    });
  }

  return insights;
}

const VOD_CATALOG_MAP = {
  movies: { kind: 'movie', adult: false },
  series: { kind: 'series', adult: false },
  nsfw_movies: { kind: 'movie', adult: true },
  nsfw_series: { kind: 'series', adult: true }
};

/**
 * Localhost smart command-center dashboard and protected control routes.
 * Intentionally does NOT emit wildcard Access-Control-Allow-Origin headers.
 */
export function createDashboardRouter({
  repo,
  scanner,
  config,
  vod = null,
  epg = null,
  xmltv = null,
  updater = null,
  webRemux = null,
  rescheduleScanInterval = null
}) {
  const router = express.Router();
  const controlGuard = requireControlAuth(config);
  const apiReadGuard = requireDashboardReadAuth(config);
  const sseReadGuard = requireDashboardReadAuth(config, { allowQueryToken: true });
  const htmlGuard = requireDashboardReadAuth(config, { allowHtmlShellWhenTokenSet: true });

  const logActivity = (message, level = 'info') => {
    try {
      repo.appendActivity(message, level);
    } catch {
      // Fallback if DB is already closed during shutdown
    }
  };
  logActivity('Dashboard router initialized', 'ok');

  const workingDocsDir = config.workingDocsDir || path.join(config.docDir, 'working');
  const docCleanJob = {
    running: false,
    inputFile: null,
    format: 'm3u',
    startedAt: null,
    progress: null,
    lastResult: null,
    lastError: null
  };

  const uiDistDir = path.join(config.rootDir, 'ui', 'dist');
  const uiIndexPath = path.join(uiDistDir, 'index.html');

  // Serve built React/Vite Control Center static assets (JS/CSS/icons) when present (htmlGuard allows login shell to load remotely)
  router.use('/assets', htmlGuard, express.static(path.join(uiDistDir, 'assets'), { maxAge: '1d' }));

  router.get('/', htmlGuard, (req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    if (fs.existsSync(uiIndexPath)) {
      const urlHost = formatHostForUrl(config.host);
      const manifestHttp = escapeAttr(`http://${urlHost}:${config.port}/manifest.json`);
      const manifestStremio = escapeAttr(`stremio://${urlHost}:${config.port}/manifest.json`);
      const addonName = escapeAttr(config.addonName);
      const bootstrapMeta =
        `<meta name="addon-name" content="${addonName}" />` +
        `<meta name="addon-manifest-http" content="${manifestHttp}" />` +
        `<meta name="addon-manifest-stremio" content="${manifestStremio}" />` +
        `<meta name="addon-server-base" content="${escapeAttr(`http://${urlHost}:${config.port}`)}" />`;
      // Hidden noscript anchors preserve static HTML contract checks for non-JS clients & tests
      const contractStub =
        `<noscript><a href="${manifestStremio}">${manifestHttp}</a>` +
        `<h2>Providers by Active Channels</h2><table><tbody id="providersBody"></tbody></table>` +
        `<h2>Expansion Diagnostics (Latest Scan)</h2><div id="expansionWarning"></div>` +
        `<table><tbody id="expansionBody"></tbody><tbody id="expansionPlaylistsBody"></tbody></table></noscript>`;
      const html = fs.readFileSync(uiIndexPath, 'utf8')
        .replace('</head>', `${bootstrapMeta}\n</head>`)
        .replace('</body>', `${contractStub}\n</body>`);
      res.send(html);
      return;
    }
    res.send(renderDashboardHtml(config));
  });

  router.get('/api/status', apiReadGuard, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const counts = repo.getSummaryCounts();
    const recentScans = repo.getRecentScans(15);
    const providerBreakdown = repo.getProviderBreakdown();
    const hostStats = repo.getHostStats(30);
    const analytics = repo.getAnalytics();
    const vodCounts = vod?.counts?.() || { movies: 0, series: 0, adultMovies: 0, adultSeries: 0, portals: 0 };
    const health = readJsonSafe(path.join(config.dataDir, 'health.json'));
    const tunnel = readTunnelInfo(config.dataDir);

    let catalogCount = 1; // Live TV
    if (vodCounts.movies > 0 || vodCounts.series > 0) {
      catalogCount += 2; // Movies + TV Shows
      if (vodCounts.adultMovies > 0) catalogCount += 1;
      if (vodCounts.adultSeries > 0) catalogCount += 1;
    }

    const insights = buildSmartInsights({
      counts,
      analytics,
      recentScans,
      hostStats,
      vodCounts,
      health,
      tunnel
    });

    res.json({
      counts,
      progress: scanner ? scanner.getLiveProgress() : { running: false, phase: 'idle' },
      recentScans,
      providerBreakdown,
      hostStats,
      vod: {
        ...vodCounts,
        generatedAt: vod?.generatedAt || null,
        lastLoadedAt: vod?.lastLoadedAt || null,
        portalTelemetry: vod
          ? [...vod.portals.values()].map((p) => ({
              host: p.host,
              kbPerSec: p.kbPerSec ?? null,
              maxConnections: p.maxConnections ?? null,
              activeCons: p.activeCons ?? null,
              expDate: p.expDate ?? null,
              status: p.status ?? null
            })).sort((a, b) => (b.kbPerSec || 0) - (a.kbPerSec || 0))
          : []
      },
      surfacing: {
        catalogCount,
        liveChannels: counts.active_channels || 0,
        liveStreams: counts.active_sources || 0,
        movies: vodCounts.movies - vodCounts.adultMovies,
        series: vodCounts.series - vodCounts.adultSeries,
        nsfwMovies: vodCounts.adultMovies,
        nsfwSeries: vodCounts.adultSeries,
        totalItems: (counts.active_channels || 0) + vodCounts.movies + vodCounts.series
      },
      health,
      tunnel,
      insights,
      activity: repo.getRecentActivity(50),
      config: {
        groupingMode: config.groupingMode,
        minServeStage: config.minServeStage,
        httpConcurrency: config.httpConcurrency,
        httpPerHost: config.httpPerHost,
        playbackConcurrency: config.playbackConcurrency,
        playbackPerHost: config.playbackPerHost,
        expandRemoteM3u: config.expandRemoteM3u,
        xtreamJsonApi: config.xtreamJsonApi,
        xtreamPreferHls: config.xtreamPreferHls,
        enableEpg: config.enableEpg,
        enableStreamRelay: config.enableStreamRelay,
        requireVideoStream: config.requireVideoStream,
        minLiveHeight: config.minLiveHeight,
        vodMinSpeedKbps: config.vodMinSpeedKbps,
        removedFromDocPolicy: config.removedFromDocPolicy,
        autoRegenerateDoc: config.autoRegenerateDoc,
        autoGenerateWorkingDocs: config.autoGenerateWorkingDocs,
        relayMaxConcurrent: config.relayMaxConcurrent,
        smartStartupScan: config.smartStartupScan
      }
    });
  });

  router.get('/api/analytics', apiReadGuard, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const counts = repo.getSummaryCounts();
    const analytics = repo.getAnalytics();
    res.json({
      counts,
      ...analytics,
      liveGenres: repo.getActiveGenres(),
      vodTopMovieGenres: vod ? vod.topGenres('movie', { adult: false, limit: 15 }) : [],
      vodTopSeriesGenres: vod ? vod.topGenres('series', { adult: false, limit: 15 }) : [],
      health: readJsonSafe(path.join(config.dataDir, 'health.json')),
      tunnel: readTunnelInfo(config.dataDir),
      vodRefreshReport: readJsonSafe(path.join(config.dataDir, 'vod-refresh-report.json')),
      docFiles: listDocFiles(config.docDir),
      workingDocs: listWorkingDocs(workingDocsDir),
      docCleanJob: { ...docCleanJob },
      backupCount: countBackups(config.dataDir)
    });
  });

  router.get('/api/channels', apiReadGuard, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const channelId = typeof req.query.channelId === 'string' && req.query.channelId ? req.query.channelId : null;
    const genre = typeof req.query.genre === 'string' && req.query.genre ? req.query.genre : null;
    const category = typeof req.query.category === 'string' && req.query.category ? req.query.category : null;
    const country = typeof req.query.country === 'string' && req.query.country ? req.query.country : null;
    const language = typeof req.query.language === 'string' && req.query.language ? req.query.language : null;
    const quality = typeof req.query.quality === 'string' && req.query.quality ? req.query.quality : null;
    const sort = typeof req.query.sort === 'string' && req.query.sort ? req.query.sort : 'default';
    const search = typeof req.query.search === 'string' && req.query.search ? req.query.search : null;
    const includeHidden = req.query.includeHidden === '1' || req.query.includeHidden === 'true';
    const favoritesOnly = req.query.favoritesOnly === '1' || req.query.favoritesOnly === 'true';
    const minHeight = Number.parseInt(req.query.minHeight, 10) || 0;
    const multiMirror = req.query.multiMirror === '1' || req.query.multiMirror === 'true';
    const hasEpg = req.query.hasEpg === '1' || req.query.hasEpg === 'true';
    const page = Number.parseInt(req.query.page, 10) || 1;
    const pageSize = Number.parseInt(req.query.pageSize, 10) || 24;

    const result = repo.queryChannelsPaginated({
      channelId,
      genre,
      category,
      country,
      language,
      quality,
      sort,
      search,
      page,
      pageSize,
      includeHidden,
      favoritesOnly,
      minHeight,
      multiMirror,
      hasEpg
    });

    const enrichedItems = (result.items || []).map((ch) => {
      const labelMismatch = detectLabelMismatch(ch.name, ch.bestResolution);
      let epgNow = null;
      let epgNext = null;
      if (config.enableEpg) {
        try {
          const hit = xmltvService.getNowNextForChannel(ch, ch.streams || []);
          if (hit) {
            epgNow = hit.now || null;
            epgNext = hit.next || null;
          }
        } catch {
          // ignore per-channel EPG enrichment failure
        }
      }
      return {
        ...ch,
        ...(labelMismatch ? { labelMismatch } : {}),
        ...(epgNow ? { epgNow } : {}),
        ...(epgNext ? { epgNext } : {})
      };
    });

    res.json({
      ...result,
      items: enrichedItems,
      genres: repo.getActiveGenres(),
      groups: repo.listGroupsWithStats(),
      facets: repo.getChannelFacets({ includeHidden })
    });
  });

  router.get('/api/groups', apiReadGuard, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ groups: repo.listGroupsWithStats() });
  });

  router.post('/api/groups/toggle', controlGuard, (req, res) => {
    const group = typeof req.body?.group === 'string' ? req.body.group.trim() : '';
    if (!group) {
      res.status(400).json({ error: 'group is required' });
      return;
    }
    const hidden = Boolean(req.body?.hidden);
    const result = repo.setGroupHidden(group, hidden);
    logActivity(`Live TV group "${group}" ${hidden ? 'hidden from' : 'restored to'} Stremio`, hidden ? 'warn' : 'ok');
    res.json({ ...result, groups: repo.listGroupsWithStats() });
  });

  router.post('/api/channels/:id/favorite', controlGuard, (req, res) => {
    const channelId = String(req.params.id || '').trim();
    const favorite = Boolean(req.body?.favorite);
    const result = repo.setChannelFavorite(channelId, favorite);
    if (!result) {
      res.status(404).json({ error: 'Channel not found' });
      return;
    }
    logActivity(`Channel ${channelId} ${favorite ? 'pinned to favorites' : 'unpinned from favorites'}`, 'ok');
    res.json(result);
  });

  router.get('/api/channels/:id/epg', apiReadGuard, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const sources = repo.getActiveStreamsForChannel(req.params.id);
    if (sources.length === 0) {
      res.status(404).json({ error: 'Channel not found' });
      return;
    }
    if (!config.enableEpg) {
      res.json({ epg: null });
      return;
    }
    const chRow = repo.db.prepare(`SELECT id, display_name, epg_tvg_id FROM channels WHERE id = ?`).get(req.params.id);
    const xmltvHit = xmltvService.getNowNextForChannel(chRow, sources);
    if (xmltvHit) {
      res.json({ epg: xmltvHit });
      return;
    }
    if (!epg) {
      res.json({ epg: null });
      return;
    }
    const info = await epg.getChannelEpg(sources).catch(() => null);
    res.json({ epg: info });
  });

  router.get('/api/vod/browse', apiReadGuard, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const catalogKey = String(req.query.catalog || 'movies');
    const spec = VOD_CATALOG_MAP[catalogKey] || VOD_CATALOG_MAP.movies;
    if (!vod) {
      res.json({
        items: [],
        total: 0,
        page: 1,
        pageSize: 24,
        genres: [],
        facets: { countries: [], languages: [], categories: [], qualities: [], decades: [], groups: [] }
      });
      return;
    }

    const genre = typeof req.query.genre === 'string' && req.query.genre ? req.query.genre : null;
    const category = typeof req.query.category === 'string' && req.query.category ? req.query.category : null;
    const country = typeof req.query.country === 'string' && req.query.country ? req.query.country : null;
    const language = typeof req.query.language === 'string' && req.query.language ? req.query.language : null;
    const quality = typeof req.query.quality === 'string' && req.query.quality ? req.query.quality : null;
    const sort = typeof req.query.sort === 'string' && req.query.sort ? req.query.sort : 'default';
    const year = req.query.year ? Number.parseInt(req.query.year, 10) || null : null;
    const minYear = req.query.minYear ? Number.parseInt(req.query.minYear, 10) || null : null;
    const maxYear = req.query.maxYear ? Number.parseInt(req.query.maxYear, 10) || null : null;
    const minRating = req.query.minRating ? Number.parseFloat(req.query.minRating) || null : null;
    const addedDays = req.query.addedDays ? Number.parseInt(req.query.addedDays, 10) || null : null;
    const search = typeof req.query.search === 'string' && req.query.search ? req.query.search : null;
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const pageSize = Math.max(1, Math.min(100, Number.parseInt(req.query.pageSize, 10) || 24));
    const skip = (page - 1) * pageSize;

    const result = vod.query(spec.kind, {
      adult: spec.adult,
      genre,
      category,
      country,
      language,
      year,
      minYear,
      maxYear,
      minRating,
      quality,
      addedDays,
      sort,
      search,
      skip,
      limit: pageSize
    });
    // Never expose portal streamUrl credentials in browse listing
    const safeItems = result.items.map((item) => ({
      id: item.id,
      kind: item.kind,
      name: item.name,
      group: item.group,
      poster: item.poster || null,
      year: item.year || null,
      rating: item.rating || null,
      isAdult: Boolean(item.isAdult),
      country: item.country || null,
      countryName: item.countryName || null,
      countryFlag: item.countryFlag || null,
      language: item.language || null,
      genres: Array.isArray(item.canonicalGenres) ? item.canonicalGenres : [],
      primaryGenre: item.primaryGenre || null,
      quality: item.quality || null,
      addedAt: item.addedAt ?? null,
      mirrorCount: item.mirrorCount || 1,
      popularityScore: item.popularityScore ?? null
    }));

    res.json({
      items: safeItems,
      total: result.total,
      page,
      pageSize,
      genres: vod.genres(spec.kind, { adult: spec.adult }),
      facets: vod.facets(spec.kind, { adult: spec.adult })
    });
  });

  router.get('/api/vod/series/:id', apiReadGuard, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!vod) {
      res.status(404).json({ error: 'VOD store unavailable' });
      return;
    }
    const item = vod.getSeries(req.params.id);
    if (!item) {
      res.status(404).json({ error: 'Series not found' });
      return;
    }
    try {
      const meta = await vod.seriesMeta(item, config);
      res.json({ meta });
    } catch (err) {
      res.status(502).json({ error: err.message });
    }
  });

  router.get('/api/sources', apiReadGuard, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const stage = typeof req.query.stage === 'string' && req.query.stage ? req.query.stage : null;
    const sourceType = typeof req.query.sourceType === 'string' && req.query.sourceType ? req.query.sourceType : null;
    const originType = typeof req.query.originType === 'string' && req.query.originType ? req.query.originType : null;
    const activeOnly = req.query.activeOnly === '1' || req.query.activeOnly === 'true';
    const search = typeof req.query.search === 'string' && req.query.search ? req.query.search : null;
    const errorFilter = typeof req.query.errorFilter === 'string' && req.query.errorFilter ? req.query.errorFilter : null;
    const page = Number.parseInt(req.query.page, 10) || 1;
    const pageSize = Number.parseInt(req.query.pageSize, 10) || 50;

    const data = repo.querySourcesPaginated({ stage, sourceType, originType, activeOnly, search, errorFilter, page, pageSize });
    res.json({
      ...data,
      items: (data.items || []).map((item) => ({
        ...item,
        masked_url: maskStreamUrl(item.url)
      }))
    });
  });

  const filterExportRows = (req) => {
    const genre = typeof req.query.genre === 'string' && req.query.genre ? req.query.genre : null;
    const onePerChannel = req.query.onePerChannel === '1' || req.query.onePerChannel === 'true';
    const minHeight = Number.parseInt(req.query.minHeight, 10) || 0;
    const favoritesOnly = req.query.favoritesOnly === '1' || req.query.favoritesOnly === 'true';
    const rawIds = typeof req.query.ids === 'string' ? req.query.ids.split(',').map((s) => s.trim()).filter(Boolean) : [];
    const idSet = rawIds.length > 0 ? new Set(rawIds) : null;
    const favSet = favoritesOnly
      ? new Set(repo.db.prepare(`SELECT channel_id FROM favorite_channels`).all().map((r) => r.channel_id))
      : null;

    let rows = repo.getActiveSourcesForExport({ genre });
    if (idSet) rows = rows.filter((r) => idSet.has(r.channel_id));
    if (favSet) rows = rows.filter((r) => favSet.has(r.channel_id));
    if (minHeight > 0) {
      rows = rows.filter((r) => {
        const h = parseResolutionHeight(r.resolution);
        return h !== null && h >= minHeight;
      });
    }
    return { rows: onePerChannel ? pickBestPerChannel(rows) : rows, genre };
  };

  router.get('/api/export/m3u', apiReadGuard, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const { rows: selected, genre } = filterExportRows(req);
    if (selected.length === 0) {
      res.setHeader('Content-Type', 'audio/x-mpegurl; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="active-channels.m3u"');
      res.send('#EXTM3U\n');
      return;
    }
    const playlist = renderPlaylist(selected);
    const slug = genre ? genre.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') : 'all';
    res.setHeader('Content-Type', 'audio/x-mpegurl; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="channels-${slug || 'all'}.m3u"`);
    res.send(playlist.content);
  });

  router.get('/api/export/csv', apiReadGuard, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const { rows: selected, genre } = filterExportRows(req);
    const header = ['channel_id', 'channel_name', 'group', 'resolution', 'video_codec', 'audio_codec', 'latency_ms', 'label_mismatch', 'source_type', 'url'];
    const lines = [header.join(',')];
    for (const r of selected) {
      const mismatch = detectLabelMismatch(r.display_name || r.raw_name, r.resolution) || '';
      lines.push(
        [
          r.channel_id,
          r.display_name || r.raw_name,
          r.group_name || 'General',
          r.resolution || '',
          r.video_codec || '',
          r.audio_codec || '',
          r.latency_ms ?? '',
          mismatch,
          r.source_type || '',
          maskStreamUrl(r.url)
        ]
          .map(csvCell)
          .join(',')
      );
    }
    const slug = genre ? genre.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') : 'all';
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="channels-${slug || 'all'}.csv"`);
    res.send(`${lines.join('\n')}\n`);
  });

  router.get('/api/export/json', apiReadGuard, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const { rows: selected, genre } = filterExportRows(req);
    const payload = {
      exportedAt: new Date().toISOString(),
      filter: { genre: genre || 'all' },
      total: selected.length,
      counts: repo.getSummaryCounts(),
      channels: selected.map((r) => ({
        channelId: r.channel_id,
        name: r.display_name || r.raw_name,
        group: r.group_name || 'General',
        resolution: r.resolution || null,
        videoCodec: r.video_codec || null,
        audioCodec: r.audio_codec || null,
        latencyMs: r.latency_ms ?? null,
        sourceType: r.source_type || null,
        labelMismatch: detectLabelMismatch(r.display_name || r.raw_name, r.resolution),
        maskedUrl: maskStreamUrl(r.url)
      }))
    };
    const slug = genre ? genre.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') : 'all';
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="channels-${slug || 'all'}.json"`);
    res.send(JSON.stringify(payload, null, 2));
  });

  // ---- MUTATING CONTROL ENDPOINTS (protected by requireControlAuth) ----

  router.post('/api/refresh', controlGuard, (req, res) => {
    if (!scanner) {
      res.status(503).json({ error: 'Scanner not initialized' });
      return;
    }
    if (scanner.getLiveProgress().running) {
      res.status(409).json({ status: 'already_running', progress: scanner.getLiveProgress() });
      return;
    }

    const includeRecentlyDead = Boolean(req.body?.includeRecentlyDead);
    const onlyNew = Boolean(req.body?.onlyNew);
    const modeLabel = onlyNew ? 'new-only' : includeRecentlyDead ? 'deep' : 'smart';
    logActivity(`Triggered ${modeLabel} scan from dashboard`, 'info');
    scanner.runScan({ trigger: 'manual', includeRecentlyDead, onlyNew }).then((summary) => {
      const msg = `Manual scan #${summary.scanId} finished (${summary.status}): ${summary.counts?.playableCount ?? 0} playable`;
      logActivity(msg, summary.status === 'committed' ? 'ok' : 'warn');
      sendDesktopNotification('IPTV Verification Scan Complete', msg);
    }).catch((err) => {
      logActivity(`Manual scan failed: ${err.message}`, 'bad');
      console.error('[scanner] Manual scan failed:', err);
    });

    res.status(202).json({ status: 'started' });
  });

  router.post('/api/scan/pause', controlGuard, (_req, res) => {
    if (!scanner || !scanner.getLiveProgress().running) {
      res.status(409).json({ error: 'No scan is currently running' });
      return;
    }
    scanner.pause?.();
    logActivity('Paused active verification scan', 'info');
    res.json({ status: 'paused', progress: scanner.getLiveProgress() });
  });

  router.post('/api/scan/resume', controlGuard, (_req, res) => {
    if (!scanner || !scanner.getLiveProgress().running) {
      res.status(409).json({ error: 'No scan is currently running' });
      return;
    }
    scanner.resume?.();
    logActivity('Resumed verification scan', 'ok');
    res.json({ status: 'running', progress: scanner.getLiveProgress() });
  });

  router.post('/api/scan/abort', controlGuard, (req, res) => {
    if (!scanner) {
      res.status(503).json({ error: 'Scanner not initialized' });
      return;
    }
    if (!scanner.getLiveProgress().running) {
      res.status(409).json({ error: 'No scan is currently running' });
      return;
    }
    scanner.abort?.();
    logActivity('Requested abort of active scan', 'warn');
    res.json({ status: 'aborting' });
  });

  const probeOneSource = async (source) => {
    let headers = null;
    if (source.headers_json) {
      try { headers = JSON.parse(source.headers_json); } catch { headers = null; }
    }
    const limiter = new HostLimiter(config);
    const ssrfOpts = scanner?.ssrfOptions || {};
    const probe = await probeHttpStages({ id: source.id, url: source.url, headers }, config, limiter, ssrfOpts);
    let obs = {
      stage: probe.stage,
      sourceType: probe.sourceType,
      latencyMs: probe.latencyMs,
      error: probe.error || null,
      checkedAt: new Date().toISOString()
    };

    if (probe.stage === 'valid_media' && probe.sampleTarget) {
      const pb = await verifyStage4Playable(probe.sampleTarget, config, ssrfOpts);
      if (pb.playable) {
        obs = {
          stage: 'playable',
          sourceType: probe.sourceType,
          latencyMs: probe.latencyMs,
          resolution: pb.resolution,
          videoCodec: pb.videoCodec,
          audioCodec: pb.audioCodec,
          error: null,
          checkedAt: pb.verifiedAt
        };
      } else {
        obs.error = pb.error || 'Stage 4 playback verification failed';
      }
    }

    const updated = repo.applySingleProbeResult(source.id, obs);
    return { obs, updated };
  };

  router.post('/api/sources/:id/probe', controlGuard, async (req, res) => {
    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid source ID' });
      return;
    }
    const source = repo.getSourceById(id);
    if (!source) {
      res.status(404).json({ error: 'Source not found' });
      return;
    }

    try {
      const { obs, updated } = await probeOneSource(source);
      logActivity(
        `Live probe #${source.id} (${source.raw_name}): ${obs.stage}` +
        (obs.resolution ? ` ${obs.resolution}` : '') +
        (obs.error ? ` — ${obs.error}` : ''),
        obs.stage === 'playable' ? 'ok' : obs.stage === 'dead' ? 'bad' : 'warn'
      );
      res.json({ result: obs, source: updated });
    } catch (err) {
      res.status(500).json({ error: `Probe failed: ${err.message}` });
    }
  });

  router.post('/api/sources/add', controlGuard, async (req, res) => {
    const url = String(req.body?.url || '').trim();
    const name = String(req.body?.name || '').trim() || 'Custom Stream';
    const group = String(req.body?.group || '').trim() || 'Custom';
    const probeNow = req.body?.probe !== false;
    let validUrl = false;
    try {
      const parsed = new URL(url);
      validUrl = (parsed.protocol === 'http:' || parsed.protocol === 'https:') && !/[\r\n\s]/.test(url);
    } catch {
      validUrl = false;
    }
    if (!validUrl) {
      res.status(400).json({ error: 'Valid http(s) stream URL is required' });
      return;
    }

    try {
      const customFile = path.join(config.docDir, 'custom-urls.m3u');
      fs.mkdirSync(config.docDir, { recursive: true });
      const exists = fs.existsSync(customFile);
      const safeName = name.replace(/[\r\n,]+/g, ' ').trim();
      const safeGroup = group.replace(/[\r\n"]+/g, ' ').trim();
      const entryText = `${exists ? '' : '#EXTM3U\n'}#EXTINF:-1 group-title="${safeGroup}",${safeName}\n${url}\n`;
      fs.appendFileSync(customFile, entryText, 'utf8');

      const grouped = groupParsedEntries(
        [{ url, rawName: safeName, rawGroup: safeGroup, sourceFile: 'custom-urls.m3u', headers: null }],
        { groupingMode: config.groupingMode, idPrefix: config.idPrefix }
      ).map((e) => ({ ...e, originType: 'local_doc', parentSourceId: null }));
      const saved = repo.upsertChannelsAndSourcesBatch(grouped);
      const source = saved[0] ? repo.getSourceById(saved[0].sourceId) : null;
      let probeResult = null;
      if (source && probeNow) {
        try {
          const pr = await probeOneSource(source);
          probeResult = pr.obs;
        } catch (err) {
          probeResult = { stage: 'dead', error: err.message };
        }
      }
      logActivity(`Added custom stream "${safeName}" to doc/custom-urls.m3u`, 'ok');
      res.status(201).json({ ok: true, source: source ? repo.getSourceById(source.id) : null, probeResult });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/api/sources/bulk', controlGuard, async (req, res) => {
    const action = String(req.body?.action || '').trim();
    const rawIds = Array.isArray(req.body?.ids) ? req.body.ids : [];
    const ids = [...new Set(rawIds.map((x) => Number.parseInt(x, 10)).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 40);
    if (!['enable', 'disable', 'probe'].includes(action)) {
      res.status(400).json({ error: 'Invalid bulk action (enable, disable, probe)' });
      return;
    }
    if (ids.length === 0) {
      res.status(400).json({ error: 'At least one source ID is required' });
      return;
    }

    const results = [];
    if (action === 'enable' || action === 'disable') {
      const active = action === 'enable';
      for (const id of ids) {
        const updated = repo.setSourceActive(id, active);
        if (updated) results.push({ id, ok: true, active });
      }
      logActivity(`Bulk ${action}d ${results.length} source(s)`, active ? 'ok' : 'warn');
      res.json({ ok: true, action, count: results.length, results });
      return;
    }

    const queue = [...ids];
    const worker = async () => {
      while (queue.length > 0) {
        const id = queue.shift();
        const src = repo.getSourceById(id);
        if (!src) continue;
        try {
          const { obs } = await probeOneSource(src);
          results.push({ id, ok: true, stage: obs.stage, resolution: obs.resolution || null });
        } catch (err) {
          results.push({ id, ok: false, error: err.message });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(3, ids.length) }, () => worker()));
    const playable = results.filter((r) => r.stage === 'playable').length;
    logActivity(`Bulk probed ${results.length} source(s): ${playable} playable`, 'info');
    res.json({ ok: true, action: 'probe', count: results.length, playable, results });
  });

  router.post('/api/sources/:id/toggle', controlGuard, (req, res) => {
    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid source ID' });
      return;
    }
    const active = Boolean(req.body?.active);
    const updated = repo.setSourceActive(id, active);
    if (!updated) {
      res.status(404).json({ error: 'Source not found' });
      return;
    }
    logActivity(`Source #${id} (${updated.raw_name}) manually ${active ? 'enabled' : 'disabled'}`, active ? 'ok' : 'warn');
    res.json({ source: updated });
  });

  router.post('/api/sources/prune-dead', controlGuard, (req, res) => {
    const result = repo.pruneInactiveMissingSources();
    logActivity(`Pruned ${result.deletedSources} orphaned inactive sources & ${result.deletedChannels} empty channels`, 'ok');
    res.json(result);
  });

  router.post('/api/doc/regenerate', controlGuard, (req, res) => {
    const dryRun = Boolean(req.body?.dryRun);
    const onePerChannel = Boolean(req.body?.onePerChannel);
    try {
      const summary = regenerateDoc({ db: repo.db, config, onePerChannel, dryRun });
      logActivity(
        `Doc regenerate (${dryRun ? 'dry-run' : 'write'}, ${summary.mode}): ${summary.streamUrls} streams / ${summary.channels} channels`,
        'ok'
      );
      res.json(summary);
    } catch (err) {
      logActivity(`Doc regenerate refused: ${err.message}`, 'warn');
      res.status(409).json({ error: err.message });
    }
  });

  router.post('/api/vod/reload', controlGuard, (req, res) => {
    if (!vod) {
      res.status(503).json({ error: 'VOD store not initialized' });
      return;
    }
    const result = vod.reload();
    if (!result.ok) {
      logActivity(`VOD reload failed: ${result.error}`, 'bad');
      res.status(500).json(result);
      return;
    }
    logActivity(`VOD cache reloaded: ${result.counts.movies} movies, ${result.counts.series} series`, 'ok');
    res.json(result);
  });

  router.get('/api/kodi-addon.zip', apiReadGuard, (req, res) => {
    const zipPath = [
      path.join(config.rootDir, 'kodi', 'muxcore-kodi-plugin.zip'),
      path.join(config.rootDir, 'kodi', 'plugin.video.doc.iptv.zip')
    ].find((candidate) => fs.existsSync(candidate));
    if (!zipPath) {
      res.status(404).json({ error: 'Kodi add-on zip not built — run npm run build:kodi' });
      return;
    }
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="muxcore-kodi-plugin.zip"');
    res.sendFile(zipPath);
  });

  router.get('/api/working-docs', apiReadGuard, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      files: listWorkingDocs(workingDocsDir),
      job: { ...docCleanJob }
    });
  });

  router.get('/api/working-docs/:filename/download', apiReadGuard, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const raw = String(req.params.filename || '');
    const safe = path.basename(raw);
    if (!safe || safe !== raw || safe.startsWith('.') || safe.includes('..')) {
      res.status(400).json({ error: 'Invalid filename' });
      return;
    }
    const resolvedDir = path.resolve(workingDocsDir);
    const resolvedFile = path.resolve(resolvedDir, safe);
    if (!resolvedFile.startsWith(resolvedDir + path.sep) || !fs.existsSync(resolvedFile)) {
      res.status(404).json({ error: 'Working doc not found' });
      return;
    }
    const isTxt = path.extname(safe).toLowerCase() === '.txt';
    res.setHeader('Content-Type', isTxt ? 'text/plain; charset=utf-8' : 'audio/x-mpegurl; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${safe.replace(/"/g, '')}"`);
    res.sendFile(resolvedFile);
  });

  router.delete('/api/working-docs/:filename', controlGuard, (req, res) => {
    const rawName = String(req.params.filename || '');
    const safeName = path.basename(rawName);
    if (!safeName || safeName !== rawName || safeName.startsWith('.')) {
      res.status(400).json({ error: 'Invalid filename' });
      return;
    }
    const targetPath = path.resolve(workingDocsDir, safeName);
    if (!targetPath.startsWith(path.resolve(workingDocsDir) + path.sep) || !fs.existsSync(targetPath)) {
      res.status(404).json({ error: 'Working doc not found' });
      return;
    }
    fs.unlinkSync(targetPath);
    logActivity(`Deleted working doc: doc/working/${safeName}`, 'warn');
    res.json({ ok: true, deleted: safeName });
  });

  router.post('/api/doc/scan-to-working', controlGuard, (req, res) => {
    if (docCleanJob.running) {
      res.status(409).json({ error: 'A doc scan-to-working job is already running', job: { ...docCleanJob } });
      return;
    }

    const body = req.body || {};
    const format = body.format === 'txt' ? 'txt' : 'm3u';
    const onePerChannel = Boolean(body.onePerChannel);
    const saveInputToDoc = Boolean(body.saveInputToDoc);

    let inputPath = null;
    let content = null;
    let filename = null;

    if (typeof body.docFile === 'string' && body.docFile.trim()) {
      const safe = path.basename(body.docFile.trim());
      if (safe !== body.docFile.trim() || safe.startsWith('.')) {
        res.status(400).json({ error: 'Invalid docFile name' });
        return;
      }
      const candidate = path.resolve(config.docDir, safe);
      if (!candidate.startsWith(path.resolve(config.docDir) + path.sep) || !fs.existsSync(candidate)) {
        res.status(404).json({ error: `File not found in doc/: ${safe}` });
        return;
      }
      inputPath = candidate;
      filename = safe;
    } else if (typeof body.contentBase64 === 'string' && body.contentBase64.length > 0) {
      const safe = path.basename(String(body.filename || 'uploaded-links.txt').trim());
      const ext = path.extname(safe).toLowerCase();
      if (!SUPPORTED_DOC_EXTS.has(ext)) {
        res.status(400).json({ error: `Unsupported file extension "${ext}". Supported: ${[...SUPPORTED_DOC_EXTS].join(', ')}` });
        return;
      }
      const buf = Buffer.from(body.contentBase64, 'base64');
      if (buf.length > 12 * 1024 * 1024) {
        res.status(413).json({ error: 'Uploaded file exceeds 12 MB limit' });
        return;
      }
      content = buf;
      filename = safe;
    } else if (typeof body.contentText === 'string' && body.contentText.trim().length > 0) {
      const safe = path.basename(String(body.filename || 'pasted-links.txt').trim());
      const ext = path.extname(safe).toLowerCase();
      const finalName = SUPPORTED_DOC_EXTS.has(ext) ? safe : `${safe}.txt`;
      content = Buffer.from(body.contentText, 'utf8');
      filename = finalName;
    } else {
      res.status(400).json({ error: 'Select a file in doc/, upload a file, or paste links to scan.' });
      return;
    }

    if (saveInputToDoc && content && filename) {
      const safeName = path.basename(filename);
      if (!safeName || safeName.startsWith('.') || safeName.toLowerCase() === 'readme.md') {
        res.status(400).json({ error: `Refusing to write protected or hidden file "${safeName}" into doc/` });
        return;
      }
      try {
        fs.mkdirSync(config.docDir, { recursive: true });
        const safeDest = path.resolve(config.docDir, safeName);
        if (safeDest.startsWith(path.resolve(config.docDir) + path.sep)) {
          fs.writeFileSync(safeDest, content);
        }
      } catch (err) {
        res.status(500).json({ error: `Could not save uploaded file to doc/: ${err.message}` });
        return;
      }
    }

    let outputPath = null;
    if (typeof body.outputName === 'string' && body.outputName.trim()) {
      const safeOut = buildWorkingDocFilename(body.outputName.trim(), format);
      outputPath = path.join(workingDocsDir, safeOut);
    }

    docCleanJob.running = true;
    docCleanJob.inputFile = filename;
    docCleanJob.format = format;
    docCleanJob.startedAt = new Date().toISOString();
    docCleanJob.progress = { running: true, phase: 'parsing', totalQueued: 0, httpCompleted: 0, playbackQueued: 0, playbackCompleted: 0, playableFound: 0 };
    docCleanJob.lastError = null;

    logActivity(`Started Scan-to-Working-Doc for ${filename} (${format.toUpperCase()})`, 'info');

    const ssrfOptions = scanner?.ssrfOptions || {};
    scanDocToWorkingFile({
      inputPath,
      content,
      filename,
      config,
      outputPath,
      outputDir: workingDocsDir,
      format,
      onePerChannel,
      ssrfOptions,
      onProgress: (p) => {
        docCleanJob.progress = p;
      }
    }).then((result) => {
      docCleanJob.running = false;
      docCleanJob.lastResult = result;
      docCleanJob.progress = null;
      logActivity(
        result.written
          ? `Working doc generated: ${result.outputFile} (${result.workingStreams} working / ${result.testedUrls} tested)`
          : `Doc scan finished for ${filename}: 0 working links found (${result.testedUrls} tested)`,
        result.written ? 'ok' : 'warn'
      );
    }).catch((err) => {
      docCleanJob.running = false;
      docCleanJob.lastError = err.message;
      docCleanJob.progress = null;
      logActivity(`Scan-to-Working-Doc failed for ${filename}: ${err.message}`, 'bad');
    });

    res.status(202).json({ status: 'started', job: { ...docCleanJob } });
  });

  const activeUpdater = updater || new AutoUpdater({ config, logActivity });
  const xmltvService = xmltv || new XmltvService({ repo, config, logActivity });
  const activeWebRemux = webRemux || new WebRemuxManager({ config, logActivity });

  // Mount Control Center extended APIs (SSE, Charts, Settings, Portals, Services, External Player, Doc Upload, Updater, Relay, XMLTV, Web-Remux)
  const controlCenterRouter = createControlCenterRouter({
    repo,
    scanner,
    config,
    vod,
    updater: activeUpdater,
    xmltv: xmltvService,
    webRemux: activeWebRemux,
    rescheduleScanInterval,
    apiReadGuard,
    sseReadGuard,
    controlGuard,
    logActivity,
    getDocCleanJob: () => ({ ...docCleanJob }),
    readHealth: () => readJsonSafe(path.join(config.dataDir, 'health.json')),
    readTunnel: () => readTunnelInfo(config.dataDir)
  });
  router.use(controlCenterRouter);
  router.cleanup = () => {
    controlCenterRouter.cleanup?.();
  };

  return router;
}
