import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import express from 'express';
import { parsePortalUrls, fetchXtreamAccountInfo } from '../vod/xtreamVod.js';
import { SUPPORTED_DOC_EXTS } from '../docCleaner.js';
import { maskStreamUrl } from './dashboardRoutes.js';
import { normalizeEpgKey } from '../checker/xmltvService.js';
import { computeHealthScores, sendDesktopNotification } from '../checker/diagnostics.js';
import { captureSourceThumbnail } from '../checker/thumbnailService.js';

const execFileAsync = promisify(execFile);

const ALLOWED_SYSTEMD_UNITS = new Set([
  'stremio-doc-addon.service',
  'stremio-doc-proxy.service',
  'stremio-doc-tunnel.service',
  'stremio-doc-health.timer',
  'stremio-doc-vod-refresh.timer'
]);

const ALLOWED_SYSTEMD_ACTIONS = new Set(['start', 'stop', 'restart']);

const EDITABLE_SETTINGS_SCHEMA = {
  minLiveHeight: { type: 'int', min: 0, max: 2160, envKey: 'MIN_LIVE_HEIGHT', label: 'Min Live TV Height (px)', scope: 'live' },
  requireVideoStream: { type: 'bool', envKey: 'REQUIRE_VIDEO_STREAM', label: 'Exclude Audio-Only Live Streams', scope: 'live' },
  filterPromoDividers: { type: 'bool', envKey: 'FILTER_PROMO_DIVIDERS', label: 'Filter Promo / Divider Channels', scope: 'live' },
  filterVodInLiveTv: { type: 'bool', envKey: 'FILTER_VOD_IN_LIVE_TV', label: 'Filter VOD Files in Live TV', scope: 'live' },
  minServeStage: { type: 'enum', values: ['playable', 'valid_media'], envKey: 'MIN_SERVE_STAGE', label: 'Minimum Serve Stage', scope: 'next_scan' },
  groupingMode: { type: 'enum', values: ['tvg-id', 'none', 'fuzzy-name'], envKey: 'GROUPING_MODE', label: 'Channel Grouping Mode', scope: 'next_scan' },
  xtreamPreferHls: { type: 'bool', envKey: 'XTREAM_PREFER_HLS', label: 'Prefer HLS (.m3u8) on Xtream Live', scope: 'live' },
  enableEpg: { type: 'bool', envKey: 'ENABLE_EPG', label: 'Enable Live EPG & XMLTV', scope: 'live' },
  enableCinemetaLookup: { type: 'bool', envKey: 'ENABLE_CINEMETA_LOOKUP', label: 'Enable Cinemeta Enrichment', scope: 'live' },
  enableStreamRelay: { type: 'bool', envKey: 'ENABLE_STREAM_RELAY', label: 'Enable Signed Stream Relay', scope: 'live' },
  relayMaxConcurrent: { type: 'int', min: 1, max: 64, envKey: 'RELAY_MAX_CONCURRENT', label: 'Relay Max Concurrent Streams', scope: 'live' },
  relayProxyHlsSegments: { type: 'bool', envKey: 'RELAY_PROXY_HLS_SEGMENTS', label: 'Proxy HLS Segments via Relay', scope: 'live' },
  relayMultiplex: { type: 'bool', envKey: 'RELAY_MULTIPLEX', label: 'Multiplex Shared Live Streams (1 → N Viewers)', scope: 'live' },
  vodMinSpeedKbps: { type: 'int', min: 0, max: 50000, envKey: 'VOD_MIN_SPEED_KBPS', label: 'VOD Min Portal Speed (KB/s)', scope: 'next_import' },
  vodIncludeLanguages: { type: 'list', envKey: 'VOD_INCLUDE_LANGUAGES', label: 'VOD Include Languages (csv)', scope: 'live' },
  vodExcludeLanguages: { type: 'list', envKey: 'VOD_EXCLUDE_LANGUAGES', label: 'VOD Exclude Languages (csv)', scope: 'live' },
  httpConcurrency: { type: 'int', min: 1, max: 50, envKey: 'HTTP_CONCURRENCY', label: 'HTTP Verify Concurrency', scope: 'next_scan' },
  playbackConcurrency: { type: 'int', min: 1, max: 10, envKey: 'PLAYBACK_CONCURRENCY', label: 'Stage 4 FFmpeg Concurrency', scope: 'next_scan' },
  httpTimeoutMs: { type: 'int', min: 500, max: 30000, envKey: 'HTTP_TIMEOUT_MS', label: 'HTTP Probe Timeout (ms)', scope: 'next_scan' },
  remoteM3uMaxChannels: { type: 'int', min: 100, max: 50000, envKey: 'REMOTE_M3U_MAX_CHANNELS', label: 'Remote M3U Expansion Budget', scope: 'next_scan' },
  deadRecheckHours: { type: 'int', min: 0, max: 168, envKey: 'DEAD_RECHECK_HOURS', label: 'Dead URL Recheck Cooldown (hours)', scope: 'next_scan' },
  graceWindowMinutes: { type: 'int', min: 0, max: 10080, envKey: 'GRACE_WINDOW_MINUTES', label: 'Missing Channel Grace Window (min)', scope: 'next_scan' },
  maxConsecutiveFails: { type: 'int', min: 1, max: 20, envKey: 'MAX_CONSECUTIVE_FAILS', label: 'Failures Before Deactivation', scope: 'next_scan' },
  removedFromDocPolicy: { type: 'enum', values: ['grace', 'immediate'], envKey: 'REMOVED_FROM_DOC_POLICY', label: 'Removed-from-doc Policy', scope: 'next_scan' },
  scanIntervalMinutes: { type: 'int', min: 0, max: 1440, envKey: 'SCAN_INTERVAL_MINUTES', label: 'Auto Scan Interval (min, 0 = off)', scope: 'live' },
  smartStartupScan: { type: 'bool', envKey: 'SMART_STARTUP_SCAN', label: 'Smart Startup Scan Skip', scope: 'restart' },
  autoRegenerateDoc: { type: 'bool', envKey: 'AUTO_REGENERATE_DOC', label: 'Auto Flatten doc/tv.txt', scope: 'next_scan' },
  autoGenerateWorkingDocs: { type: 'bool', envKey: 'AUTO_GENERATE_WORKING_DOCS', label: 'Auto Generate doc/working/*', scope: 'next_scan' },
  updateRepo: { type: 'string', envKey: 'UPDATE_REPO', label: 'GitHub Releases Repo (owner/name)', scope: 'live' },
  autoUpdateEnabled: { type: 'bool', envKey: 'AUTO_UPDATE_ENABLED', label: 'Check GitHub Releases Automatically', scope: 'live' },
  autoUpdateInstall: { type: 'bool', envKey: 'AUTO_UPDATE_INSTALL', label: 'Auto-Install New Releases (SHA-256 Verified)', scope: 'live' },
  autoUpdateIntervalHours: { type: 'int', min: 1, max: 168, envKey: 'AUTO_UPDATE_INTERVAL_HOURS', label: 'Update Check Interval (hours)', scope: 'live' }
};

function readSettingsFile(dataDir) {
  const filePath = path.join(dataDir, 'settings.json');
  try {
    if (!fs.existsSync(filePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeSettingsFile(dataDir, data) {
  fs.mkdirSync(dataDir, { recursive: true });
  const filePath = path.join(dataDir, 'settings.json');
  const tmpPath = `${filePath}.tmp-${process.pid}`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmpPath, filePath);
}

function parsePortalUrl(rawLine) {
  return parsePortalUrls(rawLine)[0] || null;
}

function readPortalsFile(portalsPath) {
  if (!fs.existsSync(portalsPath)) return [];
  const lines = fs.readFileSync(portalsPath, 'utf8').split(/\r?\n/);
  const out = [];
  const seen = new Set();
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const parsed = parsePortalUrl(trimmed);
    if (!parsed) continue;
    if (seen.has(parsed.id)) continue;
    seen.add(parsed.id);
    out.push({
      id: parsed.id,
      host: parsed.host,
      maskedUrl: maskStreamUrl(trimmed),
      rawLine: trimmed
    });
  }
  return out;
}

async function querySystemdUnit(unit) {
  try {
    const { stdout } = await execFileAsync(
      'systemctl',
      [
        '--user',
        'show',
        unit,
        '--property=Id,LoadState,ActiveState,SubState,MainPID,MemoryCurrent,ActiveEnterTimestamp,NextElapseUSecRealtime'
      ],
      { timeout: 3000 }
    );
    const props = {};
    for (const line of stdout.split(/\r?\n/)) {
      const idx = line.indexOf('=');
      if (idx > 0) props[line.slice(0, idx)] = line.slice(idx + 1);
    }
    const memRaw = Number(props.MemoryCurrent);
    return {
      unit,
      available: true,
      loadState: props.LoadState || 'unknown',
      activeState: props.ActiveState || 'unknown',
      subState: props.SubState || 'unknown',
      pid: Number(props.MainPID) || 0,
      memoryBytes: Number.isFinite(memRaw) && memRaw > 0 && memRaw < 1e15 ? memRaw : null,
      activeSince: props.ActiveEnterTimestamp || null,
      nextElapse: props.NextElapseUSecRealtime || null
    };
  } catch (err) {
    return {
      unit,
      available: false,
      activeState: 'unavailable',
      subState: 'unavailable',
      error: err.message
    };
  }
}

function buildLocalBaseUrl(config) {
  const rawHost = String(config.host || '127.0.0.1').trim();
  const target = rawHost === '0.0.0.0' || rawHost === '::' || rawHost === '[::]' ? '127.0.0.1' : rawHost;
  const formatted = target.includes(':') && !target.startsWith('[') ? `[${target}]` : target;
  return `http://${formatted}:${config.port}`;
}

export function createControlCenterRouter({
  repo,
  scanner,
  config,
  vod = null,
  updater = null,
  xmltv = null,
  webRemux = null,
  rescheduleScanInterval = null,
  apiReadGuard,
  sseReadGuard = apiReadGuard,
  controlGuard,
  logActivity,
  getDocCleanJob,
  readHealth,
  readTunnel
}) {
  const router = express.Router();

  // Track managed VOD import/refresh child process
  let vodImportChild = null;
  const vodImportJob = {
    running: false,
    mode: null,
    startedAt: null,
    finishedAt: null,
    exitCode: null,
    logs: []
  };

  // ---- 1. LIVE SSE STREAM (/api/events) ----
  router.get('/api/events', sseReadGuard, (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    let closed = false;
    let timer = null;

    const cleanup = () => {
      if (closed) return;
      closed = true;
      if (timer) clearTimeout(timer);
      clearInterval(heartbeat);
    };

    const sendSnapshot = () => {
      if (closed || res.writableEnded || res.destroyed) return;
      try {
        const counts = repo.getSummaryCounts();
        const progress = scanner ? scanner.getLiveProgress() : { running: false, phase: 'idle' };
        const vodCounts = vod?.counts?.() || { movies: 0, series: 0, adultMovies: 0, adultSeries: 0, portals: 0 };
        const payload = {
          ts: Date.now(),
          progress,
          counts,
          vod: vodCounts,
          docCleanJob: getDocCleanJob ? getDocCleanJob() : null,
          vodImportJob: {
            running: vodImportJob.running,
            mode: vodImportJob.mode,
            startedAt: vodImportJob.startedAt,
            finishedAt: vodImportJob.finishedAt,
            exitCode: vodImportJob.exitCode,
            tail: vodImportJob.logs.slice(-12)
          },
          updater: updater?.getCompactTick?.() || null,
          relay: req.app?.locals?.executeRelay?.getTelemetry?.() || null,
          health: readHealth ? readHealth() : null
        };
        res.write(`event: tick\ndata: ${JSON.stringify(payload)}\n\n`);
      } catch {
        cleanup();
      }
    };

    const schedule = () => {
      if (closed || res.writableEnded || res.destroyed) return;
      const relayActive = (req.app?.locals?.executeRelay?.getTelemetry?.()?.sessions?.length || 0) > 0;
      const busy = Boolean(
        scanner?.getLiveProgress?.()?.running ||
        vodImportJob.running ||
        getDocCleanJob?.()?.running ||
        updater?.state?.updating ||
        relayActive
      );
      timer = setTimeout(() => {
        if (closed) return;
        sendSnapshot();
        schedule();
      }, busy ? 1500 : 5000);
      timer.unref?.();
    };

    const heartbeat = setInterval(() => {
      if (closed || res.writableEnded || res.destroyed) {
        cleanup();
        return;
      }
      try { res.write(': keepalive\n\n'); } catch { cleanup(); }
    }, 15000);
    heartbeat.unref?.();

    req.on('close', cleanup);
    res.on('close', cleanup);

    sendSnapshot();
    schedule();
  });

  // ---- 2. RICH CHART & TOPOLOGY TELEMETRY (/api/telemetry/charts) ----
  router.get('/api/telemetry/charts', apiReadGuard, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const counts = repo.getSummaryCounts();
    const analytics = repo.getAnalytics();
    const recentScans = repo.getRecentScans(30);
    const hostStats = repo.getHostStats(25);
    const vodCounts = vod?.counts?.() || { movies: 0, series: 0, adultMovies: 0, adultSeries: 0, portals: 0 };
    const health = readHealth ? readHealth() : null;
    const tunnel = readTunnel ? readTunnel() : null;

    const scanHistory = [...recentScans].reverse().map((s) => {
      const tested = Number(s.tested_urls) || 0;
      const playable = Number(s.playable_count) || 0;
      return {
        id: s.id,
        trigger: s.trigger,
        status: s.status,
        startedAt: s.started_at,
        tested,
        playable,
        dead: Number(s.dead_count) || 0,
        media: Number(s.media_count) || 0,
        linksPerSec: s.links_per_sec ?? 0,
        elDelayP99Ms: s.el_delay_p99_ms ?? 0,
        successRate: tested > 0 ? Math.round((playable / tested) * 100) : 0
      };
    });

    const total = Number(counts.total_sources) || 0;
    const dead = Number(counts.dead_sources) || 0;
    const playlists = Number(counts.iptv_playlists) || 0;
    const reachablePlus = Math.max(0, total - dead);
    const validMediaPlus = (Number(counts.valid_media_sources) || 0) + (Number(counts.playable_sources) || 0);
    const playable = Number(counts.playable_sources) || 0;
    const active = Number(counts.active_sources) || 0;

    const portalScatter = vod
      ? [...vod.portals.values()].map((p) => ({
          id: p.id,
          host: p.host,
          kbPerSec: p.kbPerSec ?? 0,
          activeCons: p.activeCons ?? 0,
          maxConnections: p.maxConnections ?? 1,
          status: p.status || 'Unknown',
          expDate: p.expDate || null
        })).sort((a, b) => b.kbPerSec - a.kbPerSec)
      : [];

    const hostReliability = hostStats.map((h) => ({
      hostname: h.hostname,
      totalRequests: h.total_requests,
      successCount: h.success_count,
      successRate: h.total_requests > 0 ? Math.round((h.success_count / h.total_requests) * 100) : 0,
      timeouts: h.timeouts,
      rateLimited: h.rate_limited_429,
      connResets: h.conn_resets,
      avgLatencyMs: h.avg_latency_ms ?? 0
    }));

    const checkByName = (needle) =>
      (health?.checks || []).find((c) => String(c.name || '').toLowerCase().includes(needle)) || null;

    const scoreRows = repo.db
      .prepare(`
        SELECT s.url, s.stage, s.is_active, s.resolution, s.video_codec, s.latency_ms, s.raw_name,
               c.display_name, c.group_name
        FROM sources s
        LEFT JOIN channels c ON c.id = s.channel_id
        WHERE s.source_type <> 'iptv_playlist' OR s.source_type IS NULL
        LIMIT 8000
      `)
      .all();
    const { providerScores, groupScores } = computeHealthScores(scoreRows);

    res.json({
      scanHistory,
      funnel: {
        total,
        reachablePlus,
        playlists,
        validMediaPlus,
        playable,
        active,
        dead,
        filteredOut: Math.max(0, playable - active)
      },
      qualities: analytics.qualities || [],
      videoCodecs: analytics.videoCodecs || [],
      protocols: analytics.protocols || [],
      topErrors: analytics.topErrors || [],
      topLiveGenres: analytics.topLiveGenres || [],
      vodTopMovieGenres: vod ? vod.topGenres('movie', { adult: false, limit: 12 }) : [],
      vodTopSeriesGenres: vod ? vod.topGenres('series', { adult: false, limit: 12 }) : [],
      portalScatter,
      hostReliability,
      providerScores,
      groupScores,
      topology: {
        liveChannels: counts.active_channels || 0,
        liveStreams: counts.active_sources || 0,
        totalSources: counts.total_sources || 0,
        movies: vodCounts.movies,
        series: vodCounts.series,
        vodPortals: vodCounts.portals,
        scannerRunning: Boolean(scanner?.getLiveProgress?.()?.running),
        relayEnabled: Boolean(config.enableStreamRelay),
        epgEnabled: Boolean(config.enableEpg),
        proxyOk: checkByName('proxy')?.ok ?? null,
        tunnelOk: checkByName('tunnel')?.ok ?? Boolean(tunnel?.manifestUrl),
        tunnelHost: tunnel?.host || null,
        kodiZipReady: [
          path.join(config.rootDir, 'kodi', 'muxcore-kodi-plugin.zip'),
          path.join(config.rootDir, 'kodi', 'plugin.video.doc.iptv.zip')
        ].some((p) => fs.existsSync(p))
      }
    });
  });

  // ---- 3. RUNTIME SETTINGS STUDIO (GET / PUT /api/settings) ----
  router.get('/api/settings', apiReadGuard, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const values = {};
    for (const key of Object.keys(EDITABLE_SETTINGS_SCHEMA)) {
      values[key] = config[key];
    }
    res.json({
      values,
      savedOverrides: readSettingsFile(config.dataDir),
      schema: EDITABLE_SETTINGS_SCHEMA
    });
  });

  router.put('/api/settings', controlGuard, (req, res) => {
    const incoming = req.body && typeof req.body === 'object' ? req.body : {};
    const saved = readSettingsFile(config.dataDir);
    const staged = {};
    const updatedKeys = [];

    for (const [key, spec] of Object.entries(EDITABLE_SETTINGS_SCHEMA)) {
      if (!(key in incoming)) continue;
      const raw = incoming[key];
      let coerced;
      if (spec.type === 'bool') {
        if (typeof raw === 'boolean') {
          coerced = raw;
        } else if (typeof raw === 'string') {
          const normalized = raw.trim().toLowerCase();
          if (!['true', 'false', '1', '0', 'yes', 'no', 'on', 'off'].includes(normalized)) continue;
          coerced = ['true', '1', 'yes', 'on'].includes(normalized);
        } else {
          continue;
        }
      } else if (spec.type === 'int') {
        const n = Number.parseInt(raw, 10);
        if (!Number.isFinite(n)) continue;
        coerced = Math.max(spec.min, Math.min(spec.max, n));
      } else if (spec.type === 'enum') {
        const v = String(raw || '').trim().toLowerCase();
        if (!spec.values.includes(v)) continue;
        coerced = v;
      } else if (spec.type === 'list') {
        coerced = Array.isArray(raw)
          ? raw.map((s) => String(s).trim().toLowerCase()).filter(Boolean)
          : String(raw || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
      } else if (spec.type === 'string') {
        const s = String(raw || '').trim().slice(0, 160);
        if (!s) continue;
        if (key === 'updateRepo' && !/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(s)) {
          res.status(400).json({ error: 'updateRepo must be in "owner/repo" format' });
          return;
        }
        coerced = s;
      } else {
        continue;
      }

      staged[key] = coerced;
      updatedKeys.push(key);
    }

    // Commit staged changes atomically only after all keys pass validation
    for (const key of updatedKeys) {
      config[key] = staged[key];
      saved[key] = staged[key];
    }

    if (updatedKeys.length > 0) {
      writeSettingsFile(config.dataDir, saved);
      // Sync live VOD language filters if changed
      if (vod && (updatedKeys.includes('vodIncludeLanguages') || updatedKeys.includes('vodExcludeLanguages'))) {
        vod.includeLanguages = config.vodIncludeLanguages;
        vod.excludeLanguages = config.vodExcludeLanguages;
        vod.reload();
      }
      // Reschedule periodic scanner timer live if scanIntervalMinutes changed
      if (updatedKeys.includes('scanIntervalMinutes')) {
        rescheduleScanInterval?.();
      }
      // Reschedule background auto-updater if updater settings changed
      if (
        updater &&
        (updatedKeys.includes('autoUpdateEnabled') ||
          updatedKeys.includes('autoUpdateInstall') ||
          updatedKeys.includes('autoUpdateIntervalHours') ||
          updatedKeys.includes('updateRepo'))
      ) {
        if (config.autoUpdateEnabled) updater.startScheduler?.();
        else updater.stopScheduler?.();
      }
      logActivity(`Updated runtime settings: ${updatedKeys.join(', ')}`, 'ok');
    }

    const values = {};
    for (const key of Object.keys(EDITABLE_SETTINGS_SCHEMA)) {
      values[key] = config[key];
    }
    res.json({ ok: true, updatedKeys, values, savedOverrides: readSettingsFile(config.dataDir) });
  });

  router.post('/api/settings/reset', controlGuard, (_req, res) => {
    const filePath = path.join(config.dataDir, 'settings.json');
    try {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch {
      // ignore
    }
    logActivity('Cleared saved overrides in data/settings.json (ENV defaults active on next restart)', 'warn');
    res.json({ ok: true, savedOverrides: {} });
  });

  // ---- CHANNEL METADATA CURATION (PUT /api/channels/:id) ----
  router.put('/api/channels/:id', controlGuard, (req, res) => {
    const channelId = String(req.params.id || '').trim();
    if (!channelId) {
      res.status(400).json({ error: 'Channel ID is required' });
      return;
    }
    const { name, group, logo, epgTvgId } = req.body || {};
    const updated = repo.updateChannelMetadata(channelId, { name, group, logo, epgTvgId });
    if (!updated) {
      res.status(404).json({ error: 'Channel not found' });
      return;
    }
    logActivity(`Updated channel "${updated.display_name}" (${updated.group_name})`, 'ok');
    res.json({ ok: true, channel: updated });
  });

  router.post('/api/channels/bulk', controlGuard, (req, res) => {
    const channelIds = Array.isArray(req.body?.channelIds) ? req.body.channelIds : [];
    const action = typeof req.body?.action === 'string' ? req.body.action.trim() : '';
    const group = typeof req.body?.group === 'string' ? req.body.group.trim() : null;
    if (channelIds.length === 0) {
      res.status(400).json({ error: 'channelIds array is required' });
      return;
    }
    if (!['favorite', 'unfavorite', 'set_group'].includes(action)) {
      res.status(400).json({ error: 'action must be favorite, unfavorite, or set_group' });
      return;
    }
    if (action === 'set_group' && !group) {
      res.status(400).json({ error: 'group is required for set_group action' });
      return;
    }
    const result = repo.bulkUpdateChannels({ channelIds, action, group });
    logActivity(`Bulk channel action "${action}" applied to ${result.updated} channel(s)`, 'ok');
    res.json({ ok: true, ...result });
  });

  // ---- 4. VOD PORTAL MANAGER & IN-APP IMPORT/REFRESH ----
  router.get('/api/portals', apiReadGuard, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const configured = readPortalsFile(config.vodPortalsPath);
    const telemetryById = vod ? vod.portals : new Map();
    const portals = configured.map((p) => {
      const t = telemetryById.get(p.id) || null;
      return {
        id: p.id,
        host: p.host,
        maskedUrl: p.maskedUrl,
        inCache: Boolean(t),
        kbPerSec: t?.kbPerSec ?? null,
        activeCons: t?.activeCons ?? null,
        maxConnections: t?.maxConnections ?? null,
        status: t?.status ?? null,
        expDate: t?.expDate ?? null
      };
    }).sort((a, b) => {
      if (a.inCache !== b.inCache) return a.inCache ? -1 : 1;
      return (b.kbPerSec || 0) - (a.kbPerSec || 0);
    });
    res.json({
      portals,
      job: {
        running: vodImportJob.running,
        mode: vodImportJob.mode,
        startedAt: vodImportJob.startedAt,
        finishedAt: vodImportJob.finishedAt,
        exitCode: vodImportJob.exitCode,
        logs: vodImportJob.logs.slice(-80)
      }
    });
  });

  router.post('/api/portals', controlGuard, async (req, res) => {
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    const probeFirst = req.body?.probe !== false;
    if (/[\r\n]/.test(rawUrl)) {
      res.status(400).json({ error: 'Portal URL must be a single line' });
      return;
    }
    const parsed = parsePortalUrl(rawUrl);
    if (!parsed) {
      res.status(400).json({ error: 'Invalid Xtream portal URL (must include username and password query parameters)' });
      return;
    }

    let account = null;
    if (probeFirst) {
      account = await fetchXtreamAccountInfo(parsed.url, config).catch(() => null);
    }

    const existing = readPortalsFile(config.vodPortalsPath);
    if (existing.some((p) => p.id === parsed.id)) {
      res.status(409).json({ error: `Portal ${parsed.host} with these credentials already exists`, account });
      return;
    }

    fs.mkdirSync(path.dirname(config.vodPortalsPath), { recursive: true });
    const prevText = fs.existsSync(config.vodPortalsPath) ? fs.readFileSync(config.vodPortalsPath, 'utf8') : '';
    const sep = prevText && !prevText.endsWith('\n') ? '\n' : '';
    fs.writeFileSync(config.vodPortalsPath, `${prevText}${sep}${parsed.url}\n`, { encoding: 'utf8', mode: 0o600 });
    try { fs.chmodSync(config.vodPortalsPath, 0o600); } catch { /* ignore */ }

    logActivity(`Added Xtream VOD portal: ${parsed.host}`, 'ok');
    res.status(201).json({
      ok: true,
      portal: { id: parsed.id, host: parsed.host, maskedUrl: maskStreamUrl(rawUrl) },
      account
    });
  });

  router.delete('/api/portals/:id', controlGuard, (req, res) => {
    const targetId = String(req.params.id || '').trim();
    if (!fs.existsSync(config.vodPortalsPath)) {
      res.status(404).json({ error: 'No portals.txt file found' });
      return;
    }
    const lines = fs.readFileSync(config.vodPortalsPath, 'utf8').split(/\r?\n/);
    let removedHost = null;
    const kept = [];
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed && !trimmed.startsWith('#')) {
        const parsed = parsePortalUrl(trimmed);
        if (parsed && parsed.id === targetId) {
          removedHost = parsed.host;
          continue;
        }
      }
      kept.push(line);
    }
    if (!removedHost) {
      res.status(404).json({ error: 'Portal not found' });
      return;
    }
    fs.writeFileSync(config.vodPortalsPath, kept.join('\n').replace(/\n*$/, '\n'), { encoding: 'utf8', mode: 0o600 });
    logActivity(`Removed Xtream VOD portal: ${removedHost}`, 'warn');
    res.json({ ok: true, removedHost });
  });

  router.post('/api/portals/:id/probe', controlGuard, async (req, res) => {
    const targetId = String(req.params.id || '').trim();
    const list = readPortalsFile(config.vodPortalsPath);
    const entry = list.find((p) => p.id === targetId);
    if (!entry) {
      res.status(404).json({ error: 'Portal not found' });
      return;
    }
    const parsed = parsePortalUrl(entry.rawLine);
    if (!parsed) {
      res.status(400).json({ error: 'Could not parse portal credentials' });
      return;
    }
    const t0 = Date.now();
    try {
      const account = await fetchXtreamAccountInfo(parsed.url, config);
      const latencyMs = Date.now() - t0;
      if (!account) {
        res.status(502).json({ error: `Portal ${parsed.host} returned no valid Xtream account info`, latencyMs });
        return;
      }
      logActivity(`Probed VOD portal ${parsed.host}: ${account.status || 'Active'} (${latencyMs}ms)`, 'ok');
      res.json({ ok: true, host: parsed.host, latencyMs, account });
    } catch (err) {
      res.status(502).json({ error: `Probe failed for ${parsed.host}: ${err.message}` });
    }
  });

  router.post('/api/vod/import/abort', controlGuard, (_req, res) => {
    if (!vodImportJob.running || !vodImportChild) {
      res.status(409).json({ error: 'No VOD import job is currently running' });
      return;
    }
    try {
      vodImportChild.kill('SIGTERM');
      vodImportJob.logs.push(`[${new Date().toISOString().slice(11, 19)}] Abort requested by user (SIGTERM)...`);
      logActivity('Aborted running VOD import job', 'warn');
      res.json({ ok: true, status: 'aborting' });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/api/vod/import', controlGuard, (req, res) => {
    if (vodImportJob.running) {
      res.status(409).json({ error: 'A VOD import/refresh job is already running', job: vodImportJob });
      return;
    }
    const refresh = Boolean(req.body?.refresh);
    const scriptPath = path.join(config.rootDir, 'scripts', 'import-vod.js');
    const args = refresh ? [scriptPath, '--refresh'] : [scriptPath];

    vodImportJob.running = true;
    vodImportJob.mode = refresh ? 'refresh' : 'full';
    vodImportJob.startedAt = new Date().toISOString();
    vodImportJob.finishedAt = null;
    vodImportJob.exitCode = null;
    vodImportJob.logs = [`[${new Date().toISOString().slice(11, 19)}] Starting VOD ${vodImportJob.mode} import...`];

    logActivity(`Started VOD ${vodImportJob.mode} import from Control Center`, 'info');

    const childEnv = {
      ...process.env,
      VOD_MIN_SPEED_KBPS: String(config.vodMinSpeedKbps ?? 350),
      VOD_INCLUDE_LANGUAGES: (config.vodIncludeLanguages || []).join(','),
      VOD_EXCLUDE_LANGUAGES: (config.vodExcludeLanguages || []).join(',')
    };

    const child = spawn(process.execPath, args, {
      cwd: config.rootDir,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    vodImportChild = child;

    const appendLines = (chunk) => {
      for (const line of chunk.toString('utf8').split(/\r?\n/)) {
        const clean = line.trim();
        if (!clean) continue;
        vodImportJob.logs.push(clean);
        if (vodImportJob.logs.length > 150) vodImportJob.logs.shift();
      }
    };
    child.stdout.on('data', appendLines);
    child.stderr.on('data', appendLines);
    child.on('close', (code) => {
      if (vodImportChild === child) vodImportChild = null;
      vodImportJob.running = false;
      vodImportJob.finishedAt = new Date().toISOString();
      vodImportJob.exitCode = code ?? 0;
      if (code === 0) {
        vod?.reload?.();
        logActivity(`VOD ${vodImportJob.mode} import completed cleanly`, 'ok');
        sendDesktopNotification('VOD Catalog Updated', `VOD ${vodImportJob.mode} import completed cleanly.`);
      } else {
        logActivity(`VOD ${vodImportJob.mode} import exited with code ${code}`, 'bad');
      }
    });
    child.on('error', (err) => {
      if (vodImportChild === child) vodImportChild = null;
      vodImportJob.running = false;
      vodImportJob.finishedAt = new Date().toISOString();
      vodImportJob.exitCode = -1;
      vodImportJob.logs.push(`Spawn error: ${err.message}`);
      logActivity(`VOD import failed: ${err.message}`, 'bad');
    });

    res.status(202).json({ status: 'started', mode: vodImportJob.mode });
  });

  // ---- 5. DOC FILE MANAGER (Upload / Delete in doc/) ----
  router.post('/api/doc/upload', controlGuard, (req, res) => {
    const rawName = String(req.body?.filename || '').trim();
    const safe = path.basename(rawName);
    const ext = path.extname(safe).toLowerCase();
    if (!safe || safe !== rawName || safe.startsWith('.') || !SUPPORTED_DOC_EXTS.has(ext)) {
      res.status(400).json({ error: `Invalid filename or unsupported extension. Allowed: ${[...SUPPORTED_DOC_EXTS].join(', ')}` });
      return;
    }

    let buf;
    if (typeof req.body?.contentBase64 === 'string' && req.body.contentBase64.length > 0) {
      buf = Buffer.from(req.body.contentBase64, 'base64');
    } else if (typeof req.body?.contentText === 'string') {
      buf = Buffer.from(req.body.contentText, 'utf8');
    } else {
      res.status(400).json({ error: 'Provide contentBase64 or contentText' });
      return;
    }

    if (buf.length > 12 * 1024 * 1024) {
      res.status(413).json({ error: 'File exceeds 12 MB limit' });
      return;
    }

    fs.mkdirSync(config.docDir, { recursive: true });
    const target = path.resolve(config.docDir, safe);
    if (!target.startsWith(path.resolve(config.docDir) + path.sep)) {
      res.status(400).json({ error: 'Invalid path' });
      return;
    }
    fs.writeFileSync(target, buf);
    logActivity(`Uploaded ${safe} (${buf.length} bytes) to doc/`, 'ok');
    res.status(201).json({ ok: true, name: safe, size: buf.length });
  });

  router.delete('/api/doc/files/:filename', controlGuard, (req, res) => {
    const raw = String(req.params.filename || '');
    const safe = path.basename(raw);
    if (!safe || safe !== raw || safe.startsWith('.') || safe.toLowerCase() === 'readme.md') {
      res.status(400).json({ error: 'Invalid filename' });
      return;
    }
    const target = path.resolve(config.docDir, safe);
    if (!target.startsWith(path.resolve(config.docDir) + path.sep) || !fs.existsSync(target)) {
      res.status(404).json({ error: 'File not found in doc/' });
      return;
    }
    fs.unlinkSync(target);
    logActivity(`Deleted doc/${safe}`, 'warn');
    res.json({ ok: true, deleted: safe });
  });

  // ---- 6. SYSTEMD SERVICES, LOGS & ON-DEMAND HEALTH CHECK ----
  router.get('/api/services', apiReadGuard, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const units = [...ALLOWED_SYSTEMD_UNITS];
    const results = await Promise.all(units.map((u) => querySystemdUnit(u)));
    res.json({
      services: results,
      health: readHealth ? readHealth() : null,
      tunnel: readTunnel ? readTunnel() : null
    });
  });

  router.post('/api/services/:unit/:action', controlGuard, async (req, res) => {
    const unit = String(req.params.unit || '').trim();
    const action = String(req.params.action || '').trim().toLowerCase();
    if (!ALLOWED_SYSTEMD_UNITS.has(unit) || !ALLOWED_SYSTEMD_ACTIONS.has(action)) {
      res.status(400).json({ error: 'Disallowed service unit or action' });
      return;
    }

    logActivity(`Requested systemd ${action} on ${unit}`, action === 'stop' ? 'warn' : 'info');

    // If restarting ourselves, respond 202 before issuing the restart so the HTTP call finishes cleanly
    if (unit === 'stremio-doc-addon.service' && (action === 'restart' || action === 'stop')) {
      res.status(202).json({ ok: true, scheduled: true, unit, action });
      const t = setTimeout(() => {
        const child = spawn('systemctl', ['--user', action, unit], { detached: true, stdio: 'ignore' });
        child.on('error', () => {});
        child.unref();
      }, 250);
      t.unref?.();
      return;
    }

    try {
      await execFileAsync('systemctl', ['--user', action, unit], { timeout: 10000 });
      const state = await querySystemdUnit(unit);
      res.json({ ok: true, service: state });
    } catch (err) {
      res.status(500).json({ error: err.stderr || err.message });
    }
  });

  router.get('/api/services/:unit/logs', apiReadGuard, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const unit = String(req.params.unit || '').trim();
    if (!ALLOWED_SYSTEMD_UNITS.has(unit)) {
      res.status(400).json({ error: 'Disallowed service unit' });
      return;
    }
    const lines = Math.max(10, Math.min(300, Number.parseInt(req.query.lines, 10) || 80));
    try {
      const { stdout } = await execFileAsync(
        'journalctl',
        ['--user', '-u', unit, '-n', String(lines), '--no-pager', '-o', 'short-iso'],
        { timeout: 5000 }
      );
      res.json({ unit, lines: stdout.split(/\r?\n/).filter(Boolean) });
    } catch (err) {
      res.status(500).json({ error: err.message, lines: [] });
    }
  });

  router.post('/api/health/run', controlGuard, async (req, res) => {
    try {
      const scriptPath = path.join(config.rootDir, 'scripts', 'health-check.js');
      await execFileAsync(process.execPath, [scriptPath], { cwd: config.rootDir, timeout: 15000 });
      const fresh = readHealth ? readHealth() : null;
      logActivity(`Ran on-demand health check (${fresh?.overall || 'ok'})`, fresh?.overall === 'ok' ? 'ok' : 'warn');
      res.json({ ok: true, health: fresh });
    } catch (err) {
      const fresh = readHealth ? readHealth() : null;
      res.status(200).json({ ok: false, error: err.message, health: fresh });
    }
  });

  // ---- 7. NATIVE LOCAL PLAYER LAUNCHER (MPV / VLC) ----
  router.post('/api/play-external', controlGuard, (req, res) => {
    const player = String(req.body?.player || 'mpv').toLowerCase();
    if (player !== 'mpv' && player !== 'vlc') {
      res.status(400).json({ error: 'Only mpv and vlc are supported' });
      return;
    }
    const kind = String(req.body?.kind || '').toLowerCase();
    const rawId = String(req.body?.id || '').trim();
    if (!rawId) {
      res.status(400).json({ error: 'id is required' });
      return;
    }

    const pass = encodeURIComponent(config.adminToken || 'local');
    const localBase = buildLocalBaseUrl(config);
    let streamUrl = null;
    let title = 'MuxCore';

    if (kind === 'live') {
      const sid = Number.parseInt(rawId, 10);
      const src = Number.isInteger(sid) ? repo.getSourceById(sid) : null;
      if (!src) { res.status(404).json({ error: 'Live source not found' }); return; }
      streamUrl = `${localBase}/live/local/${pass}/${src.id}.m3u8`;
      title = src.raw_name || 'Live TV';
    } else if (kind === 'movie' && vod) {
      const movie = vod.getMovie(rawId);
      if (!movie) { res.status(404).json({ error: 'Movie not found' }); return; }
      streamUrl = `${localBase}/movie/local/${pass}/${encodeURIComponent(movie.id)}.mp4`;
      title = movie.name || 'Movie';
    } else if (kind === 'episode' && vod) {
      const ext = rawId.includes(':')
        ? rawId.split(':').pop()
        : rawId.includes('_')
          ? rawId.split('_').pop()
          : 'mp4';
      const safeExt = /^[a-z0-9]{2,5}$/i.test(ext) ? ext : 'mp4';
      streamUrl = `${localBase}/series/local/${pass}/${encodeURIComponent(rawId)}.${safeExt}`;
      title = String(req.body?.title || 'Episode').slice(0, 100);
    } else {
      res.status(400).json({ error: 'Invalid kind (live, movie, episode)' });
      return;
    }

    const args = player === 'mpv'
      ? [`--force-media-title=${title}`, '--hwdec=auto-safe', streamUrl]
      : ['--meta-title', title, streamUrl];

    let responded = false;
    const child = spawn(player, args, {
      detached: true,
      stdio: 'ignore',
      env: process.env
    });
    child.once('error', (err) => {
      if (responded) return;
      responded = true;
      res.status(500).json({ error: `Could not launch ${player}: ${err.message}` });
    });
    child.once('spawn', () => {
      child.unref();
      if (responded) return;
      responded = true;
      logActivity(`Launched ${player.toUpperCase()} for "${title}"`, 'ok');
      res.json({ ok: true, player, title });
    });
  });

  // ---- 8. GITHUB RELEASES AUTO-UPDATER ----
  router.get('/api/updater/status', apiReadGuard, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!updater) {
      res.status(503).json({ error: 'Auto-updater unavailable' });
      return;
    }
    if (typeof req.query.desktopVersion === 'string' && req.query.desktopVersion.trim()) {
      updater.reportRunningDesktopVersion?.(req.query.desktopVersion.trim());
    }
    if (updater.state.desktopPackageManager === null && !updater.state.lastCheckedAt) {
      await updater.refreshDesktopPackageInfo?.().catch(() => {});
    }
    res.json(updater.getStatus());
  });

  router.post('/api/updater/check', controlGuard, async (req, res) => {
    if (!updater) {
      res.status(503).json({ error: 'Auto-updater unavailable' });
      return;
    }
    const allowAutoInstall = req.body?.allowAutoInstall !== false;
    const desktopVersion = typeof req.body?.desktopVersion === 'string' ? req.body.desktopVersion.trim() : null;
    const status = await updater.checkForUpdates({ allowAutoInstall, desktopVersion });
    res.json(status);
  });

  router.post('/api/updater/apply', controlGuard, (req, res) => {
    if (!updater) {
      res.status(503).json({ error: 'Auto-updater unavailable' });
      return;
    }
    if (updater.state.updating) {
      res.status(409).json({ error: 'Update already in progress', status: updater.getStatus() });
      return;
    }
    if (typeof req.body?.desktopVersion === 'string' && req.body.desktopVersion.trim()) {
      updater.reportRunningDesktopVersion?.(req.body.desktopVersion.trim());
    }
    const skipRestart = Boolean(req.body?.skipRestart);
    const force = Boolean(req.body?.force);
    updater.applyUpdate({ skipRestart, force }).catch((err) => {
      console.error('[updater] Apply update failed:', err.message);
    });
    res.status(202).json({ ok: true, status: 'started', updater: updater.getStatus() });
  });

  // ---- 9. LIVE ACTIVE STREAMS & RELAY TELEMETRY (Masqueradarr + Dispatcharr) ----
  router.get('/api/relay/sessions', apiReadGuard, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const telemetry = req.app?.locals?.executeRelay?.getTelemetry?.() || {
      activeUpstream: 0,
      maxConcurrent: config.relayMaxConcurrent || 8,
      totalViewers: 0,
      totalBitrateKbps: 0,
      multiplexedSaves: 0,
      sessions: []
    };
    res.json(telemetry);
  });

  router.post('/api/relay/sessions/:id/kill', controlGuard, (req, res) => {
    const killed = req.app?.locals?.executeRelay?.killSession?.(String(req.params.id || ''));
    if (!killed) {
      res.status(404).json({ error: 'Active stream session not found' });
      return;
    }
    logActivity(`Disconnected active stream session ${req.params.id}`, 'warn');
    res.json({ ok: true, id: req.params.id });
  });

  // ---- 10. RUNTIME QoS LEADERBOARD & PROVIDER MAINTENANCE MODE (Tuliprox) ----
  router.get('/api/qos', apiReadGuard, (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const rows = repo.getQosLeaderboard(40).map((r) => ({
      sourceId: r.source_id,
      channelName: r.display_name || r.raw_name,
      resolution: r.resolution || null,
      host: (() => { try { return new URL(r.url).hostname; } catch { return 'unknown'; } })(),
      attempts: r.play_attempts,
      successes: r.play_successes,
      failures: r.play_failures,
      failovers: r.failover_events,
      successRate: r.play_attempts > 0 ? Math.round((r.play_successes / r.play_attempts) * 100) : 0,
      totalBytes: r.total_bytes,
      lastPlayedAt: r.last_played_at,
      lastError: r.last_error
    }));
    res.json({
      leaderboard: rows,
      mutedHosts: repo.listMutedHosts()
    });
  });

  router.get('/api/providers/maintenance', apiReadGuard, (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ mutedHosts: repo.listMutedHosts() });
  });

  router.post('/api/providers/maintenance', controlGuard, (req, res) => {
    const hostname = String(req.body?.hostname || '').trim().toLowerCase();
    if (!hostname || !/^[a-z0-9.-]+(?::\d+)?$/.test(hostname)) {
      res.status(400).json({ error: 'Valid hostname is required' });
      return;
    }
    const cleanHost = hostname.split(':')[0];
    const muted = Boolean(req.body?.muted);
    const reason = String(req.body?.reason || '').trim();
    const result = repo.setHostMuted(cleanHost, muted, reason);
    logActivity(
      `Provider host "${cleanHost}" ${muted ? 'placed in maintenance (muted)' : 'restored from maintenance'}`,
      muted ? 'warn' : 'ok'
    );
    res.json({ ok: true, result, mutedHosts: repo.listMutedHosts() });
  });

  // ---- 11. XMLTV EPG AGGREGATOR & TV GUIDE GRID (Dispatcharr) ----
  router.get('/api/epg/sources', apiReadGuard, (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      sources: repo.listXmltvSources(),
      refreshing: Boolean(xmltv?.refreshing)
    });
  });

  router.post('/api/epg/sources', controlGuard, (req, res) => {
    const name = String(req.body?.name || '').trim() || 'XMLTV Feed';
    const url = String(req.body?.url || '').trim();
    let validUrl = false;
    try {
      const u = new URL(url);
      validUrl = (u.protocol === 'http:' || u.protocol === 'https:') && !/[\r\n\s]/.test(url);
    } catch {
      validUrl = false;
    }
    if (!validUrl) {
      res.status(400).json({ error: 'Valid http(s) XMLTV URL is required' });
      return;
    }
    try {
      const added = repo.addXmltvSource({ name, url });
      logActivity(`Added XMLTV EPG source "${added.name}"`, 'ok');
      res.status(201).json({ ok: true, source: added });
    } catch (err) {
      res.status(409).json({ error: err.message });
    }
  });

  router.patch('/api/epg/sources/:id', controlGuard, (req, res) => {
    const id = Number(req.params.id);
    const updated = repo.updateXmltvSource(id, {
      enabled: req.body?.enabled,
      name: req.body?.name
    });
    if (!updated) {
      res.status(404).json({ error: 'XMLTV source not found' });
      return;
    }
    logActivity(`XMLTV source "${updated.name}" ${updated.enabled ? 'enabled' : 'paused'}`, 'info');
    res.json({ ok: true, source: updated });
  });

  router.delete('/api/epg/sources/:id', controlGuard, (req, res) => {
    const ok = repo.deleteXmltvSource(Number(req.params.id));
    if (!ok) {
      res.status(404).json({ error: 'XMLTV source not found' });
      return;
    }
    logActivity(`Removed XMLTV EPG source #${req.params.id}`, 'warn');
    res.json({ ok: true });
  });

  router.post('/api/epg/refresh', controlGuard, async (_req, res) => {
    if (!xmltv) {
      res.status(503).json({ error: 'XMLTV service unavailable' });
      return;
    }
    const result = await xmltv.refreshAll();
    res.json({ ...result, sources: repo.listXmltvSources() });
  });

  router.get('/api/epg/guide', apiReadGuard, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const hours = Math.max(2, Math.min(24, Number.parseInt(req.query.hours, 10) || 6));
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const pageSize = Math.max(10, Math.min(100, Number.parseInt(req.query.pageSize, 10) || 80));
    const genre = typeof req.query.genre === 'string' && req.query.genre.trim() ? req.query.genre.trim() : null;
    const category = typeof req.query.category === 'string' && req.query.category.trim() ? req.query.category.trim() : null;
    const country = typeof req.query.country === 'string' && req.query.country.trim() ? req.query.country.trim() : null;
    const language = typeof req.query.language === 'string' && req.query.language.trim() ? req.query.language.trim() : null;
    const favoritesOnly = req.query.favoritesOnly === '1' || req.query.favoritesOnly === 'true';
    const minHeight = Number.parseInt(req.query.minHeight, 10) || 0;
    const onlyMatched = req.query.onlyMatched === '1' || req.query.onlyMatched === 'true';
    const nowMs = Date.now();
    const fromMs = nowMs - 30 * 60 * 1000;
    const toMs = nowMs + hours * 3600 * 1000;
    const search = typeof req.query.search === 'string' && req.query.search.trim() ? req.query.search.trim() : null;

    const chPage = repo.queryChannelsPaginated({
      search,
      genre,
      category,
      country,
      language,
      favoritesOnly,
      minHeight,
      page,
      pageSize,
      includeHidden: false,
      hasEpg: onlyMatched
    });

    const pageKeys = [];
    const chKeyMap = new Map();
    for (const ch of chPage.items || []) {
      const keys = [
        normalizeEpgKey(ch.epgTvgId),
        normalizeEpgKey(ch.name),
        ...(ch.streams || []).map((s) => normalizeEpgKey(s.rawTvgId)),
        ...(ch.streams || []).map((s) => normalizeEpgKey(s.rawName))
      ].filter(Boolean);
      chKeyMap.set(ch.id, keys);
      pageKeys.push(...keys);
    }

    const rows = repo.queryEpgForKeys(pageKeys, { fromMs, toMs, limit: 15000 });
    const byKey = new Map();
    for (const r of rows) {
      if (!byKey.has(r.channel_key)) byKey.set(r.channel_key, []);
      byKey.get(r.channel_key).push({
        title: r.title,
        description: r.description || '',
        category: r.category || '',
        startMs: r.start_ms,
        endMs: r.end_ms
      });
    }

    const channels = (chPage.items || []).map((ch) => {
      const keys = chKeyMap.get(ch.id) || [];
      let matched = [];
      for (const k of keys) {
        if (byKey.has(k)) {
          matched = byKey.get(k);
          break;
        }
      }
      return {
        id: ch.id,
        name: ch.name,
        genre: ch.group || 'General',
        category: ch.category || 'General',
        country: ch.country || null,
        countryFlag: ch.countryFlag || null,
        language: ch.language || null,
        isFavorite: Boolean(ch.isFavorite),
        logo: ch.logo || null,
        bestSourceId: ch.bestSourceId || ch.streams?.[0]?.id || null,
        resolution: ch.bestResolution || null,
        programs: matched
      };
    });

    // Sort channels with matched EPG programs first so the guide grid is immediately populated
    channels.sort((a, b) => (b.programs.length > 0 ? 1 : 0) - (a.programs.length > 0 ? 1 : 0));

    res.json({
      nowMs,
      fromMs,
      toMs,
      hours,
      page: chPage.page,
      pageSize: chPage.pageSize,
      totalChannels: chPage.total,
      genres: repo.getActiveGenres(),
      facets: repo.getChannelFacets({ includeHidden: false }),
      totalPrograms: rows.length,
      sources: repo.listXmltvSources(),
      channels
    });
  });

  router.get('/api/epg/search', apiReadGuard, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const hours = Math.max(1, Math.min(48, Number.parseInt(req.query.hours, 10) || 12));
    const limit = Math.max(1, Math.min(60, Number.parseInt(req.query.limit, 10) || 30));
    if (q.length < 2) {
      res.json({ items: [], nowMs: Date.now() });
      return;
    }

    const nowMs = Date.now();
    // Single-JOIN load of all active channels + normalized EPG keys (avoids N+1 paginated loop)
    const activeChannels = repo.listActiveChannelsForEpg();
    const keyToChannel = new Map();
    for (const ch of activeChannels) {
      const keys = [
        normalizeEpgKey(ch.epgTvgId),
        normalizeEpgKey(ch.name),
        ...ch.rawTvgIds.map((t) => normalizeEpgKey(t)),
        ...ch.rawNames.map((n) => normalizeEpgKey(n))
      ].filter(Boolean);
      for (const k of keys) {
        if (!keyToChannel.has(k)) keyToChannel.set(k, ch);
      }
    }

    const allowedKeys = [...keyToChannel.keys()];
    if (allowedKeys.length === 0) {
      res.json({ items: [], nowMs });
      return;
    }

    const progRows = repo.searchEpgPrograms(q, {
      fromMs: nowMs,
      toMs: nowMs + hours * 3600 * 1000,
      limit: limit * 2,
      allowedKeys
    });

    const items = [];
    const seen = new Set();
    for (const r of progRows) {
      const ch = keyToChannel.get(r.channel_key);
      if (!ch || !ch.bestSourceId) continue;
      const dedupeKey = `${ch.id}:${r.start_ms}:${r.title}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      items.push({
        channelId: ch.id,
        channelName: ch.name,
        genre: ch.group || 'General',
        logo: ch.logo || null,
        bestSourceId: ch.bestSourceId,
        resolution: ch.bestResolution || null,
        streams: [],
        title: r.title,
        description: r.description || '',
        category: r.category || '',
        startMs: r.start_ms,
        endMs: r.end_ms,
        isLive: r.start_ms <= nowMs && r.end_ms > nowMs
      });
      if (items.length >= limit) break;
    }

    res.json({ items, nowMs });
  });

  // ---- BACKUPS & ONE-CLICK RESTORE (data/backups/*.bak) ----
  const backupsDir = path.join(config.dataDir, 'backups');

  router.get('/api/backups', apiReadGuard, (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      if (!fs.existsSync(backupsDir)) {
        res.json({ backups: [] });
        return;
      }
      const backups = fs
        .readdirSync(backupsDir, { withFileTypes: true })
        .filter((d) => d.isFile() && !d.name.startsWith('.'))
        .map((d) => {
          const st = fs.statSync(path.join(backupsDir, d.name));
          return { name: d.name, size: st.size, mtime: st.mtime.toISOString() };
        })
        .sort((a, b) => b.mtime.localeCompare(a.mtime));
      res.json({ backups });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.get('/api/backups/:filename/download', apiReadGuard, (req, res) => {
    const rawName = String(req.params.filename || '');
    const safeName = path.basename(rawName);
    if (!safeName || safeName !== rawName || safeName.startsWith('.')) {
      res.status(400).json({ error: 'Invalid backup filename' });
      return;
    }
    const targetPath = path.resolve(backupsDir, safeName);
    if (!targetPath.startsWith(path.resolve(backupsDir) + path.sep) || !fs.existsSync(targetPath)) {
      res.status(404).json({ error: 'Backup not found' });
      return;
    }
    res.download(targetPath, safeName);
  });

  router.post('/api/backups/:filename/restore', controlGuard, (req, res) => {
    const rawName = String(req.params.filename || '');
    const safeName = path.basename(rawName);
    if (!safeName || safeName !== rawName || safeName.startsWith('.')) {
      res.status(400).json({ error: 'Invalid backup filename' });
      return;
    }
    const targetPath = path.resolve(backupsDir, safeName);
    if (!targetPath.startsWith(path.resolve(backupsDir) + path.sep) || !fs.existsSync(targetPath)) {
      res.status(404).json({ error: 'Backup not found' });
      return;
    }
    const destPath = path.join(config.docDir, 'tv.txt');
    fs.mkdirSync(config.docDir, { recursive: true });
    fs.copyFileSync(targetPath, destPath);
    logActivity(`Restored backup ${safeName} → doc/tv.txt`, 'warn');
    res.json({ ok: true, restored: safeName, target: 'doc/tv.txt' });
  });

  // ---- TUNNEL BOOTSTRAP (generate tunnel-secret & ed25519 tunnel-key) ----
  router.post('/api/tunnel/setup', controlGuard, async (_req, res) => {
    try {
      fs.mkdirSync(config.dataDir, { recursive: true });
      const secretPath = path.join(config.dataDir, 'tunnel-secret');
      const keyPath = path.join(config.dataDir, 'tunnel-key');
      let createdSecret = false;
      let createdKey = false;
      if (!fs.existsSync(secretPath) || !fs.readFileSync(secretPath, 'utf8').trim()) {
        const secret = crypto.randomBytes(24).toString('base64url');
        fs.writeFileSync(secretPath, `${secret}\n`, { encoding: 'utf8', mode: 0o600 });
        createdSecret = true;
      }
      if (!fs.existsSync(keyPath)) {
        await execFileAsync('ssh-keygen', ['-t', 'ed25519', '-N', '', '-f', keyPath], { timeout: 10000 });
        createdKey = true;
      }
      logActivity(
        `Tunnel prerequisites ready (${createdSecret ? 'generated secret' : 'existing secret'}, ${createdKey ? 'generated ed25519 key' : 'existing key'})`,
        'ok'
      );
      res.json({ ok: true, createdSecret, createdKey });
    } catch (err) {
      res.status(500).json({ error: `Tunnel setup failed: ${err.message}` });
    }
  });

  // ---- 12. ON-DEMAND FFMPEG WEB-REMUX PREVIEW (Dispatcharr) ----
  router.get('/api/preview/hls/:sourceId/index.m3u8', apiReadGuard, async (req, res) => {
    if (!webRemux) {
      res.status(503).end('web remux unavailable');
      return;
    }
    const sid = Number.parseInt(req.params.sourceId, 10);
    const src = Number.isInteger(sid) ? repo.getSourceById(sid) : null;
    if (!src) {
      res.status(404).end('source not found');
      return;
    }
    const pass = encodeURIComponent(config.adminToken || 'local');
    // Force SSRF-validated, DNS-pinned relay so FFmpeg never follows raw 302 redirects
    const localStreamUrl = `${buildLocalBaseUrl(config)}/live/local/${pass}/${src.id}.ts?forceRelay=1`;
    try {
      const session = await webRemux.ensureSession(src.id, localStreamUrl);
      const playlist = fs.readFileSync(session.playlistPath, 'utf8');
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.send(playlist);
    } catch (err) {
      res.status(502).end(`web remux failed: ${err.message}`);
    }
  });

  router.get('/api/preview/hls/:sourceId/:seg', apiReadGuard, (req, res) => {
    if (!webRemux) {
      res.status(503).end('web remux unavailable');
      return;
    }
    const segPath = webRemux.getSegmentPath(req.params.sourceId, req.params.seg);
    if (!segPath) {
      res.status(404).end('segment not found');
      return;
    }
    res.setHeader('Content-Type', 'video/mp2t');
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(segPath);
  });

  router.delete('/api/preview/hls/:sourceId', controlGuard, (req, res) => {
    webRemux?.stop?.(req.params.sourceId);
    res.json({ ok: true });
  });

  // ---- ON-DEMAND STREAM THUMBNAIL SNAPSHOT (GET /api/sources/:id/thumbnail) ----
  router.get('/api/sources/:id/thumbnail', apiReadGuard, async (req, res) => {
    const sourceId = Number.parseInt(req.params.id, 10);
    if (!Number.isFinite(sourceId) || sourceId <= 0) {
      res.status(400).json({ error: 'Invalid source id' });
      return;
    }
    const source = repo.getSourceById(sourceId);
    if (!source) {
      res.status(404).json({ error: 'Source not found' });
      return;
    }
    try {
      const force = req.query.refresh === '1' || req.query.refresh === 'true';
      const { filePath } = await captureSourceThumbnail(source, config, { force });
      res.setHeader('Content-Type', 'image/jpeg');
      res.setHeader('Cache-Control', 'no-store');
      res.sendFile(filePath);
    } catch (err) {
      res.status(502).json({ error: err.message });
    }
  });

  router.cleanup = () => {
    if (vodImportChild) {
      try {
        vodImportChild.kill('SIGTERM');
      } catch {
        // ignore
      }
      vodImportChild = null;
    }
  };

  return router;
}
