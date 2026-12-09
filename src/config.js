import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function readPackageVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
    return String(pkg.version || '3.0.0');
  } catch {
    return '3.0.0';
  }
}

function parseBool(value, defaultValue) {
  if (value === undefined || value === null || value === '') return defaultValue;
  return ['1', 'true', 'yes', 'on'].includes(String(value).trim().toLowerCase());
}

function parseIntClamped(value, defaultValue, min, max) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return defaultValue;
  return Math.max(min, Math.min(max, n));
}

function parseFloatClamped(value, defaultValue, min, max) {
  const n = Number.parseFloat(value);
  if (!Number.isFinite(n)) return defaultValue;
  return Math.max(min, Math.min(max, n));
}

function parseList(value) {
  if (!value) return [];
  return String(value)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function loadConfig(env = process.env) {
  const docDir = path.resolve(ROOT_DIR, env.DOC_DIR || 'doc');
  const dataDir = path.resolve(ROOT_DIR, env.DATA_DIR || 'data');
  // Preserve the SQLite in-memory sentinel; resolving it would create a literal ':memory:' file on disk.
  const dbPath = !env.DB_PATH
    ? path.join(dataDir, 'addon.sqlite')
    : env.DB_PATH === ':memory:'
      ? ':memory:'
      : path.resolve(ROOT_DIR, env.DB_PATH);

  const groupingModeRaw = (env.GROUPING_MODE || 'tvg-id').trim().toLowerCase();
  const groupingMode = ['tvg-id', 'none', 'fuzzy-name'].includes(groupingModeRaw)
    ? groupingModeRaw
    : 'tvg-id';

  const removedPolicyRaw = (env.REMOVED_FROM_DOC_POLICY || 'grace').trim().toLowerCase();
  const removedFromDocPolicy = ['grace', 'immediate'].includes(removedPolicyRaw)
    ? removedPolicyRaw
    : 'grace';

  const minServeStageRaw = (env.MIN_SERVE_STAGE || 'playable').trim().toLowerCase();
  const minServeStage = ['playable', 'valid_media'].includes(minServeStageRaw)
    ? minServeStageRaw
    : 'playable';

  const cfg = {
    rootDir: ROOT_DIR,
    docDir,
    workingDocsDir: path.resolve(docDir, env.WORKING_DOCS_SUBDIR || 'working'),
    dataDir,
    dbPath,
    vodPortalsPath: path.join(dataDir, 'portals.txt'),
    vodCachePath: path.join(dataDir, 'vod-cache.json'),
    vodIndexDbPath: env.DB_PATH === ':memory:' ? ':memory:' : path.join(dataDir, 'vod-index.sqlite'),

    // Server & Security
    host: env.HOST || '127.0.0.1',
    port: parseIntClamped(env.PORT, 7000, 1, 65535),
    adminToken: env.ADMIN_TOKEN || '',
    allowPrivateHosts: parseBool(env.ALLOW_PRIVATE_HOSTS, false),
    trustedPrivateCidrs: parseList(env.TRUSTED_PRIVATE_CIDRS),

    // Grouping & Stremio
    addonId: env.ADDON_ID || 'local.doc.iptv.addon',
    addonName: env.MUXCORE_ADDON_NAME || env.ADDON_NAME || 'MuxCore',
    addonVersion: readPackageVersion(),
    idPrefix: env.ID_PREFIX || 'docsrc_',
    groupingMode,
    catalogPageSize: parseIntClamped(env.CATALOG_PAGE_SIZE, 100, 10, 200),
    minServeStage,

    // Concurrency & Politeness (conservative defaults)
    httpConcurrency: parseIntClamped(env.HTTP_CONCURRENCY, 10, 1, 50),
    httpPerHost: parseIntClamped(env.HTTP_PER_HOST, 2, 1, 10),
    playbackConcurrency: parseIntClamped(env.PLAYBACK_CONCURRENCY, 3, 1, 10),
    playbackPerHost: parseIntClamped(env.PLAYBACK_PER_HOST, 1, 1, 3),
    hostProbeSpacingMs: parseIntClamped(env.HOST_PROBE_SPACING_MS, 500, 0, 10000),
    dbBatchSize: parseIntClamped(env.DB_BATCH_SIZE, 35, 1, 200),

    // HTTP & Stage 1-3 Timeouts / Limits
    httpTimeoutMs: parseIntClamped(env.HTTP_TIMEOUT_MS, 5000, 500, 30000),
    maxRedirects: parseIntClamped(env.MAX_REDIRECTS, 5, 0, 10),
    mediaSniffBytes: parseIntClamped(env.MEDIA_SNIFF_BYTES, 16384, 2048, 262144),
    defaultUserAgent: env.DEFAULT_USER_AGENT || 'VLC/3.0.20 LibVLC/3.0.20',

    // Remote IPTV M3U Expansion Limits
    expandRemoteM3u: parseBool(env.EXPAND_REMOTE_M3U, true),
    xtreamJsonApi: parseBool(env.XTREAM_JSON_API, true),
    xtreamPreferHls: parseBool(env.XTREAM_PREFER_HLS, true),
    enableEpg: parseBool(env.ENABLE_EPG, true),
    enableStreamRelay: parseBool(env.ENABLE_STREAM_RELAY, false),
    relayMaxConcurrent: parseIntClamped(env.RELAY_MAX_CONCURRENT, 8, 1, 64),
    relayProxyHlsSegments: parseBool(env.RELAY_PROXY_HLS_SEGMENTS, true),
    relayMultiplex: parseBool(env.RELAY_MULTIPLEX, true),
    enableCinemetaLookup: parseBool(env.ENABLE_CINEMETA_LOOKUP, true),
    xtreamApiMaxBytes: parseIntClamped(env.XTREAM_API_MAX_BYTES, 16 * 1024 * 1024, 512 * 1024, 64 * 1024 * 1024),
    remoteM3uMaxBytes: parseIntClamped(env.REMOTE_M3U_MAX_BYTES, 512 * 1024, 4096, 10 * 1024 * 1024),
    remoteM3uMaxChannels: parseIntClamped(env.REMOTE_M3U_MAX_CHANNELS, 5000, 1, 50000),
    remoteM3uMaxChannelsPerPlaylist: parseIntClamped(env.REMOTE_M3U_MAX_CHANNELS_PER_PLAYLIST, 0, 0, 50000),
    remoteM3uMaxDepth: parseIntClamped(env.REMOTE_M3U_MAX_DEPTH, 3, 1, 10),
    remoteM3uMaxTotalMs: parseIntClamped(env.REMOTE_M3U_MAX_TOTAL_MS, 15000, 1000, 120000),

    // Xtream VOD / Series import
    vodRequestTimeoutMs: parseIntClamped(env.VOD_REQUEST_TIMEOUT_MS, 30000, 5000, 120000),
    vodMaxBytes: parseIntClamped(env.VOD_MAX_BYTES, 32 * 1024 * 1024, 1024 * 1024, 128 * 1024 * 1024),
    vodImportConcurrency: parseIntClamped(env.VOD_IMPORT_CONCURRENCY, 3, 1, 10),
    vodWatchCache: parseBool(env.VOD_WATCH_CACHE, true),
    vodMinSpeedKbps: parseIntClamped(env.VOD_MIN_SPEED_KBPS, 350, 0, 50000),
    vodIncludeLanguages: parseList(env.VOD_INCLUDE_LANGUAGES).map((s) => s.toLowerCase()),
    vodExcludeLanguages: parseList(env.VOD_EXCLUDE_LANGUAGES).map((s) => s.toLowerCase()),

    // Stage 4 Playback Verification Limits
    playbackSampleMaxBytes: parseIntClamped(env.PLAYBACK_SAMPLE_MAX_BYTES, 2 * 1024 * 1024, 65536, 16 * 1024 * 1024),
    playbackSampleFetchMs: parseIntClamped(env.PLAYBACK_SAMPLE_FETCH_MS, 5000, 500, 30000),
    playbackTimeoutMs: parseIntClamped(env.PLAYBACK_TIMEOUT_MS, 8000, 1000, 30000),
    playbackDecodeSeconds: parseFloatClamped(env.PLAYBACK_DECODE_SECONDS, 1.0, 0.2, 5.0),
    requireVideoStream: parseBool(env.REQUIRE_VIDEO_STREAM, true),
    filterPromoDividers: parseBool(env.FILTER_PROMO_DIVIDERS, true),
    filterVodInLiveTv: parseBool(env.FILTER_VOD_IN_LIVE_TV, true),
    minLiveHeight: parseIntClamped(env.MIN_LIVE_HEIGHT, 0, 0, 2160),
    ffprobePath: env.FFPROBE_PATH || 'ffprobe',
    ffmpegPath: env.FFMPEG_PATH || 'ffmpeg',

    // Two-Phase Scan & Grace Period
    maxConsecutiveFails: parseIntClamped(env.MAX_CONSECUTIVE_FAILS, 2, 1, 20),
    graceWindowMinutes: parseIntClamped(env.GRACE_WINDOW_MINUTES, 120, 0, 10080),
    circuitBreakerFailureRatio: parseFloatClamped(env.CIRCUIT_BREAKER_FAILURE_RATIO, 0.75, 0.1, 1.0),
    circuitBreakerMinActive: parseIntClamped(env.CIRCUIT_BREAKER_MIN_ACTIVE, 4, 1, 1000),
    removedFromDocPolicy,

    // Scheduling & Watching
    scanIntervalMinutes: parseIntClamped(env.SCAN_INTERVAL_MINUTES, 60, 0, 1440),
    scanResultsKeepScans: parseIntClamped(env.SCAN_RESULTS_KEEP_SCANS, 20, 1, 200),
    deadRecheckHours: parseIntClamped(env.DEAD_RECHECK_HOURS, 12, 0, 168),
    watchDocDir: parseBool(env.WATCH_DOC_DIR, true),
    watchDebounceMs: parseIntClamped(env.WATCH_DEBOUNCE_MS, 2000, 200, 30000),
    autoRegenerateDoc: parseBool(env.AUTO_REGENERATE_DOC, true),
    autoGenerateWorkingDocs: parseBool(env.AUTO_GENERATE_WORKING_DOCS, true),
    smartStartupScan: parseBool(env.SMART_STARTUP_SCAN, true),
    skipStartupScan: parseBool(env.SKIP_STARTUP_SCAN, false),

    // Auto-Updater (GitHub Releases)
    updateRepo: (env.MUXCORE_UPDATE_REPO || env.UPDATE_REPO || 'GeneticxCln/stremio-doc-iptv-addon').trim(),
    autoUpdateEnabled: parseBool(env.AUTO_UPDATE_ENABLED, true),
    autoUpdateInstall: parseBool(env.AUTO_UPDATE_INSTALL, false),
    autoUpdateIntervalHours: parseIntClamped(env.AUTO_UPDATE_INTERVAL_HOURS, 6, 1, 168)
  };

  // Merge user-saved Control Center overrides from data/settings.json (when not running in-memory tests)
  if (dbPath !== ':memory:') {
    const settingsFile = path.join(dataDir, 'settings.json');
    try {
      if (fs.existsSync(settingsFile)) {
        const saved = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
        if (saved && typeof saved === 'object') {
          const overrideSpecs = {
            minLiveHeight: { type: 'int', min: 0, max: 2160 },
            requireVideoStream: { type: 'bool' },
            filterPromoDividers: { type: 'bool' },
            filterVodInLiveTv: { type: 'bool' },
            xtreamPreferHls: { type: 'bool' },
            enableEpg: { type: 'bool' },
            enableStreamRelay: { type: 'bool' },
            relayMaxConcurrent: { type: 'int', min: 1, max: 64 },
            relayProxyHlsSegments: { type: 'bool' },
            relayMultiplex: { type: 'bool' },
            vodMinSpeedKbps: { type: 'int', min: 0, max: 50000 },
            vodIncludeLanguages: { type: 'list' },
            vodExcludeLanguages: { type: 'list' },
            groupingMode: { type: 'enum', values: ['tvg-id', 'none', 'fuzzy-name'] },
            httpConcurrency: { type: 'int', min: 1, max: 50 },
            playbackConcurrency: { type: 'int', min: 1, max: 10 },
            scanIntervalMinutes: { type: 'int', min: 0, max: 1440 },
            smartStartupScan: { type: 'bool' },
            autoRegenerateDoc: { type: 'bool' },
            autoGenerateWorkingDocs: { type: 'bool' },
            autoUpdateEnabled: { type: 'bool' },
            autoUpdateInstall: { type: 'bool' },
            autoUpdateIntervalHours: { type: 'int', min: 1, max: 168 },
            remoteM3uMaxChannels: { type: 'int', min: 100, max: 50000 },
            deadRecheckHours: { type: 'int', min: 0, max: 168 },
            graceWindowMinutes: { type: 'int', min: 0, max: 10080 },
            maxConsecutiveFails: { type: 'int', min: 1, max: 20 },
            enableCinemetaLookup: { type: 'bool' },
            minServeStage: { type: 'enum', values: ['playable', 'valid_media'] },
            removedFromDocPolicy: { type: 'enum', values: ['grace', 'immediate'] },
            httpTimeoutMs: { type: 'int', min: 500, max: 30000 },
            updateRepo: { type: 'repo' }
          };
          for (const [k, spec] of Object.entries(overrideSpecs)) {
            const raw = saved[k];
            if (raw === undefined || raw === null) continue;
            if (spec.type === 'bool') {
              cfg[k] = typeof raw === 'boolean' ? raw : parseBool(String(raw), cfg[k]);
            } else if (spec.type === 'int') {
              cfg[k] = parseIntClamped(raw, cfg[k], spec.min, spec.max);
            } else if (spec.type === 'enum') {
              const v = String(raw).trim().toLowerCase();
              if (spec.values.includes(v)) cfg[k] = v;
            } else if (spec.type === 'list') {
              cfg[k] = (Array.isArray(raw) ? raw : parseList(String(raw)))
                .map((s) => String(s).trim().toLowerCase())
                .filter(Boolean);
            } else if (spec.type === 'repo') {
              const s = String(raw).trim().slice(0, 160);
              if (/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(s)) cfg[k] = s;
            }
          }
        }
      }
    } catch {
      // Ignore malformed settings.json
    }
  }

  return cfg;
}
