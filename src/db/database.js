import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS channels (
  id TEXT PRIMARY KEY,
  canonical_key TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  group_name TEXT NOT NULL DEFAULT 'General',
  logo_url TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  url TEXT NOT NULL UNIQUE,
  origin_type TEXT NOT NULL DEFAULT 'local_doc' CHECK(origin_type IN ('local_doc', 'remote_m3u')),
  parent_source_id INTEGER REFERENCES sources(id) ON DELETE SET NULL,
  source_file TEXT,
  raw_name TEXT NOT NULL,
  raw_group TEXT,
  raw_tvg_id TEXT,
  raw_tvg_name TEXT,
  raw_logo TEXT,
  headers_json TEXT,
  source_type TEXT NOT NULL DEFAULT 'unknown' CHECK(source_type IN ('unknown', 'direct_media', 'hls', 'iptv_playlist')),
  stage TEXT NOT NULL DEFAULT 'dead' CHECK(stage IN ('dead', 'reachable', 'valid_playlist', 'valid_media', 'playable')),
  is_active INTEGER NOT NULL DEFAULT 0 CHECK(is_active IN (0, 1)),
  present_in_doc INTEGER NOT NULL DEFAULT 1 CHECK(present_in_doc IN (0, 1)),
  missing_since TEXT,
  latency_ms INTEGER,
  resolution TEXT,
  video_codec TEXT,
  audio_codec TEXT,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  last_checked_at TEXT,
  playable_verified_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS scans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  trigger TEXT NOT NULL DEFAULT 'manual',
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL CHECK(status IN ('running', 'evaluating', 'committed', 'degraded_preserved', 'interrupted', 'failed')),
  doc_snapshot_complete INTEGER NOT NULL DEFAULT 0,
  remote_expansion_complete INTEGER NOT NULL DEFAULT 1,
  total_urls INTEGER NOT NULL DEFAULT 0,
  tested_urls INTEGER NOT NULL DEFAULT 0,
  reachable_count INTEGER NOT NULL DEFAULT 0,
  playlist_count INTEGER NOT NULL DEFAULT 0,
  media_count INTEGER NOT NULL DEFAULT 0,
  playable_count INTEGER NOT NULL DEFAULT 0,
  iptv_playlist_count INTEGER NOT NULL DEFAULT 0,
  dead_count INTEGER NOT NULL DEFAULT 0,
  deactivated_count INTEGER NOT NULL DEFAULT 0,
  links_per_sec REAL,
  el_delay_p99_ms REAL,
  http_concurrency INTEGER,
  playback_concurrency INTEGER,
  notes TEXT,
  expansion_diagnostics TEXT
);

CREATE TABLE IF NOT EXISTS scan_results (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  scan_id INTEGER NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
  source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  observed_stage TEXT NOT NULL CHECK(observed_stage IN ('dead', 'reachable', 'valid_playlist', 'valid_media', 'playable')),
  observed_source_type TEXT NOT NULL DEFAULT 'unknown' CHECK(observed_source_type IN ('unknown', 'direct_media', 'hls', 'iptv_playlist')),
  latency_ms INTEGER,
  resolution TEXT,
  video_codec TEXT,
  audio_codec TEXT,
  error TEXT,
  checked_at TEXT NOT NULL,
  UNIQUE(scan_id, source_id)
);

CREATE TABLE IF NOT EXISTS host_stats (
  hostname TEXT PRIMARY KEY,
  total_requests INTEGER NOT NULL DEFAULT 0,
  success_count INTEGER NOT NULL DEFAULT 0,
  timeouts INTEGER NOT NULL DEFAULT 0,
  rate_limited_429 INTEGER NOT NULL DEFAULT 0,
  conn_resets INTEGER NOT NULL DEFAULT 0,
  ssrf_blocked INTEGER NOT NULL DEFAULT 0,
  avg_latency_ms REAL,
  backoff_until TEXT,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sources_active_channel
  ON sources(channel_id, is_active, stage, latency_ms);

CREATE INDEX IF NOT EXISTS idx_sources_origin_parent
  ON sources(origin_type, parent_source_id, present_in_doc);

CREATE INDEX IF NOT EXISTS idx_sources_stage_active
  ON sources(stage, is_active);

CREATE INDEX IF NOT EXISTS idx_channels_group_name
  ON channels(group_name, display_name COLLATE NOCASE, id);

CREATE INDEX IF NOT EXISTS idx_channels_name
  ON channels(display_name COLLATE NOCASE, id);

CREATE INDEX IF NOT EXISTS idx_scan_results_scan
  ON scan_results(scan_id, observed_stage);

CREATE INDEX IF NOT EXISTS idx_scans_status_started
  ON scans(status, started_at DESC);

CREATE TABLE IF NOT EXISTS hidden_groups (
  group_name TEXT PRIMARY KEY,
  hidden_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS favorite_channels (
  channel_id TEXT PRIMARY KEY REFERENCES channels(id) ON DELETE CASCADE,
  pinned_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS activity_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  level TEXT NOT NULL DEFAULT 'info',
  message TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS source_qos (
  source_id INTEGER PRIMARY KEY REFERENCES sources(id) ON DELETE CASCADE,
  play_attempts INTEGER NOT NULL DEFAULT 0,
  play_successes INTEGER NOT NULL DEFAULT 0,
  play_failures INTEGER NOT NULL DEFAULT 0,
  failover_events INTEGER NOT NULL DEFAULT 0,
  total_bytes INTEGER NOT NULL DEFAULT 0,
  last_played_at TEXT,
  last_error TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS provider_maintenance (
  hostname TEXT PRIMARY KEY,
  reason TEXT,
  muted_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS xmltv_sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  url TEXT NOT NULL UNIQUE,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_fetched_at TEXT,
  last_program_count INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS epg_programs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id INTEGER NOT NULL REFERENCES xmltv_sources(id) ON DELETE CASCADE,
  channel_key TEXT NOT NULL,
  channel_name TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  category TEXT,
  start_ms INTEGER NOT NULL,
  end_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_epg_programs_channel_time
  ON epg_programs(channel_key, start_ms, end_ms);

CREATE INDEX IF NOT EXISTS idx_epg_programs_time
  ON epg_programs(start_ms, end_ms);
`;

export function openDatabase(dbPath) {
  if (dbPath !== ':memory:') {
    const dir = path.dirname(dbPath);
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA_SQL);

  // Additive migration for databases created before expansion diagnostics existed.
  const scanColumns = db.prepare('PRAGMA table_info(scans)').all();
  if (!scanColumns.some((column) => column.name === 'expansion_diagnostics')) {
    db.exec('ALTER TABLE scans ADD COLUMN expansion_diagnostics TEXT');
  }

  // Additive migration for verified Xtream HLS sibling probing.
  const sourceColumns = db.prepare('PRAGMA table_info(sources)').all();
  if (!sourceColumns.some((column) => column.name === 'hls_sibling_ok')) {
    db.exec('ALTER TABLE sources ADD COLUMN hls_sibling_ok INTEGER');
  }

  // Additive migration for user-curated channel metadata & manual XMLTV tvg-id mapping.
  const channelColumns = db.prepare('PRAGMA table_info(channels)').all();
  if (!channelColumns.some((column) => column.name === 'epg_tvg_id')) {
    db.exec('ALTER TABLE channels ADD COLUMN epg_tvg_id TEXT');
  }
  if (!channelColumns.some((column) => column.name === 'user_edited')) {
    db.exec('ALTER TABLE channels ADD COLUMN user_edited INTEGER NOT NULL DEFAULT 0');
  }

  return db;
}

/**
 * Transitions any leftover `running` or `evaluating` scans from a prior crash
 * into `interrupted`, retaining their scan_results for diagnostics without
 * modifying any active sources.
 */
export function recoverInterruptedScans(db, nowIso = new Date().toISOString()) {
  const stmt = db.prepare(`
    UPDATE scans
    SET status = 'interrupted',
        finished_at = COALESCE(finished_at, ?),
        notes = COALESCE(notes || ' | ', '') || 'Recovered as interrupted on startup; staged scan_results retained without applying deactivations.'
    WHERE status IN ('running', 'evaluating')
  `);
  const info = stmt.run(nowIso);
  return info.changes;
}
