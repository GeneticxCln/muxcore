import { classifyLiveChannel, getCountryDisplay } from '../metadata/classifier.js';

const STAGE_RANK = {
  dead: 0,
  reachable: 1,
  valid_playlist: 2,
  valid_media: 3,
  playable: 4
};

export function meetsServeThreshold(stage, minServeStage = 'playable') {
  return (STAGE_RANK[stage] ?? 0) >= (STAGE_RANK[minServeStage] ?? 4);
}

function parseResolutionHeight(res) {
  if (!res) return 0;
  const match = String(res).match(/(\d{3,4})p/i) || String(res).match(/x(\d{3,4})/i);
  return match ? Number.parseInt(match[1], 10) : 0;
}

function minutesBetween(olderIso, newerIso) {
  if (!olderIso) return Number.POSITIVE_INFINITY;
  const diffMs = Date.parse(newerIso) - Date.parse(olderIso);
  if (!Number.isFinite(diffMs)) return Number.POSITIVE_INFINITY;
  return diffMs / 60000;
}

function escapeLikePattern(str) {
  return String(str || '').replace(/[\\%_]/g, '\\$&');
}

function buildFtsQuery(raw) {
  const tokens = String(raw || '')
    .trim()
    .split(/\s+/)
    .map((t) => t.replace(/["'*^():-]/g, '').trim())
    .filter((t) => t.length >= 2);
  if (tokens.length === 0) return null;
  return tokens.map((t) => `"${t}"*`).join(' AND ');
}

/**
 * Repository wrapping synchronous node:sqlite calls in micro-short transactions
 * and indexed, bounded queries to protect Node's event loop.
 */
export class AddonRepository {
  constructor(db, config) {
    this.db = db;
    this.config = config;
    this._scanBaselineActiveIds = new Map();
    this._prepareStatements();
  }

  _prepareStatements() {
    this.stmts = {
      upsertChannel: this.db.prepare(`
        INSERT INTO channels (id, canonical_key, display_name, group_name, logo_url, country, language, category, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          display_name = CASE
            WHEN channels.user_edited = 1 THEN channels.display_name
            WHEN channels.display_name = '' OR channels.display_name = 'Untitled Channel' THEN excluded.display_name
            ELSE channels.display_name
          END,
          group_name = CASE
            WHEN channels.user_edited = 1 THEN channels.group_name
            WHEN channels.group_name = '' OR channels.group_name = 'General' THEN excluded.group_name
            ELSE channels.group_name
          END,
          logo_url = CASE
            WHEN channels.user_edited = 1 THEN channels.logo_url
            ELSE COALESCE(NULLIF(channels.logo_url, ''), NULLIF(excluded.logo_url, ''))
          END,
          country = CASE
            WHEN channels.user_edited = 1 THEN channels.country
            ELSE COALESCE(NULLIF(channels.country, ''), NULLIF(excluded.country, ''))
          END,
          language = CASE
            WHEN channels.user_edited = 1 THEN channels.language
            ELSE COALESCE(NULLIF(channels.language, ''), NULLIF(excluded.language, ''))
          END,
          category = CASE
            WHEN channels.user_edited = 1 THEN channels.category
            WHEN channels.category IS NULL OR channels.category = '' OR channels.category = 'General' THEN COALESCE(NULLIF(excluded.category, ''), 'General')
            ELSE channels.category
          END,
          updated_at = excluded.updated_at
      `),

      getChannelByCanonicalKey: this.db.prepare(`
        SELECT id, display_name, group_name, logo_url, country, language, category, created_at FROM channels WHERE canonical_key = ?
      `),

      upsertSource: this.db.prepare(`
        INSERT INTO sources (
          channel_id, url, origin_type, parent_source_id, source_file,
          raw_name, raw_group, raw_tvg_id, raw_tvg_name, raw_logo, raw_country, raw_language, headers_json,
          present_in_doc, missing_since, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, NULL, ?, ?)
        ON CONFLICT(url) DO UPDATE SET
          channel_id = excluded.channel_id,
          origin_type = excluded.origin_type,
          parent_source_id = CASE
            WHEN excluded.origin_type = 'local_doc' THEN NULL
            ELSE COALESCE(excluded.parent_source_id, sources.parent_source_id)
          END,
          source_file = COALESCE(excluded.source_file, sources.source_file),
          raw_name = excluded.raw_name,
          raw_group = COALESCE(excluded.raw_group, sources.raw_group),
          raw_tvg_id = COALESCE(excluded.raw_tvg_id, sources.raw_tvg_id),
          raw_tvg_name = COALESCE(excluded.raw_tvg_name, sources.raw_tvg_name),
          raw_logo = COALESCE(excluded.raw_logo, sources.raw_logo),
          raw_country = COALESCE(excluded.raw_country, sources.raw_country),
          raw_language = COALESCE(excluded.raw_language, sources.raw_language),
          headers_json = COALESCE(excluded.headers_json, sources.headers_json),
          present_in_doc = 1,
          missing_since = NULL,
          updated_at = excluded.updated_at
        RETURNING id
      `),

      getSourceByUrl: this.db.prepare(`SELECT * FROM sources WHERE url = ?`),
      getSourceById: this.db.prepare(`SELECT * FROM sources WHERE id = ?`),

      createScan: this.db.prepare(`
        INSERT INTO scans (
          trigger, started_at, status, total_urls, http_concurrency, playback_concurrency
        ) VALUES (?, ?, 'running', ?, ?, ?)
        RETURNING id
      `),

      getScanById: this.db.prepare(`SELECT * FROM scans WHERE id = ?`),

      upsertScanResult: this.db.prepare(`
        INSERT INTO scan_results (
          scan_id, source_id, observed_stage, observed_source_type,
          latency_ms, resolution, video_codec, audio_codec, error, checked_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(scan_id, source_id) DO UPDATE SET
          observed_stage = excluded.observed_stage,
          observed_source_type = excluded.observed_source_type,
          latency_ms = excluded.latency_ms,
          resolution = excluded.resolution,
          video_codec = excluded.video_codec,
          audio_codec = excluded.audio_codec,
          error = excluded.error,
          checked_at = excluded.checked_at
      `),

      // Safe mid-scan promotion ONLY: promote newly/re-verified playable streams without ever deactivating anything.
      promotePassingSource: this.db.prepare(`
        UPDATE sources
        SET stage = ?,
            source_type = ?,
            is_active = 1,
            latency_ms = ?,
            resolution = COALESCE(?, resolution),
            video_codec = COALESCE(?, video_codec),
            audio_codec = COALESCE(?, audio_codec),
            consecutive_failures = 0,
            last_error = NULL,
            last_checked_at = ?,
            playable_verified_at = CASE WHEN ? = 'playable' THEN ? ELSE playable_verified_at END,
            updated_at = ?
        WHERE id = ?
      `),

      markScanEvaluating: this.db.prepare(`
        UPDATE scans SET status = 'evaluating' WHERE id = ? AND status = 'running'
      `),

      markScanFailed: this.db.prepare(`
        UPDATE scans
        SET status = 'failed',
            finished_at = ?,
            notes = ?
        WHERE id = ? AND status IN ('running', 'evaluating')
      `),

      getScanResultsForScan: this.db.prepare(`
        SELECT sr.*, s.is_active AS prev_is_active, s.consecutive_failures AS prev_failures,
               s.playable_verified_at AS prev_playable_verified_at, s.present_in_doc AS prev_present_in_doc
        FROM scan_results sr
        JOIN sources s ON s.id = sr.source_id
        WHERE sr.scan_id = ?
      `),

      updateSourceOnPass: this.db.prepare(`
        UPDATE sources
        SET stage = ?,
            source_type = ?,
            is_active = 1,
            latency_ms = ?,
            resolution = COALESCE(?, resolution),
            video_codec = COALESCE(?, video_codec),
            audio_codec = COALESCE(?, audio_codec),
            consecutive_failures = 0,
            last_error = NULL,
            last_checked_at = ?,
            playable_verified_at = CASE WHEN ? = 'playable' THEN ? ELSE playable_verified_at END,
            updated_at = ?
        WHERE id = ?
      `),

      updateSourceAsPlaylist: this.db.prepare(`
        UPDATE sources
        SET stage = ?,
            source_type = 'iptv_playlist',
            is_active = 0,
            latency_ms = ?,
            last_error = ?,
            last_checked_at = ?,
            updated_at = ?
        WHERE id = ?
      `),

      updateSourceOnFail: this.db.prepare(`
        UPDATE sources
        SET stage = ?,
            source_type = CASE WHEN ? != 'unknown' THEN ? ELSE source_type END,
            is_active = ?,
            latency_ms = COALESCE(?, latency_ms),
            consecutive_failures = ?,
            last_error = ?,
            last_checked_at = ?,
            updated_at = ?
        WHERE id = ?
      `),

      updateScanFinal: this.db.prepare(`
        UPDATE scans
        SET status = ?,
            finished_at = ?,
            doc_snapshot_complete = ?,
            remote_expansion_complete = ?,
            total_urls = ?,
            tested_urls = ?,
            reachable_count = ?,
            playlist_count = ?,
            media_count = ?,
            playable_count = ?,
            iptv_playlist_count = ?,
            dead_count = ?,
            deactivated_count = ?,
            links_per_sec = ?,
            el_delay_p99_ms = ?,
            notes = ?,
            expansion_diagnostics = ?
        WHERE id = ?
      `),

      upsertHostStat: this.db.prepare(`
        INSERT INTO host_stats (
          hostname, total_requests, success_count, timeouts,
          rate_limited_429, conn_resets, ssrf_blocked, avg_latency_ms, backoff_until, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(hostname) DO UPDATE SET
          total_requests = host_stats.total_requests + excluded.total_requests,
          success_count = host_stats.success_count + excluded.success_count,
          timeouts = host_stats.timeouts + excluded.timeouts,
          rate_limited_429 = host_stats.rate_limited_429 + excluded.rate_limited_429,
          conn_resets = host_stats.conn_resets + excluded.conn_resets,
          ssrf_blocked = host_stats.ssrf_blocked + excluded.ssrf_blocked,
          avg_latency_ms = CASE
            WHEN excluded.avg_latency_ms IS NULL THEN host_stats.avg_latency_ms
            WHEN host_stats.avg_latency_ms IS NULL THEN excluded.avg_latency_ms
            ELSE ROUND((host_stats.avg_latency_ms * 0.7) + (excluded.avg_latency_ms * 0.3), 1)
          END,
          backoff_until = COALESCE(excluded.backoff_until, host_stats.backoff_until),
          updated_at = excluded.updated_at
      `)
    };
  }

  runInTransaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // Ignore secondary rollback errors
      }
      throw err;
    }
  }

  /**
   * Batch upsert parsed channels & sources in a single short transaction.
   * Returns array of { sourceId, channelId, url }.
   */
  upsertChannelsAndSourcesBatch(entries, nowIso = new Date().toISOString()) {
    if (!entries || entries.length === 0) return [];
    return this.runInTransaction(() => {
      const saved = [];
      for (const item of entries) {
        const classified = classifyLiveChannel({
          name: item.displayName || item.rawName,
          group: item.groupName || item.rawGroup || '',
          tvgId: item.rawTvgId || null,
          rawCountry: item.rawCountry || null,
          rawLanguage: item.rawLanguage || null
        });
        // Handle ID_PREFIX changes cleanly without hitting UNIQUE(canonical_key)
        const existingByKey = this.stmts.getChannelByCanonicalKey.get(item.canonicalKey);
        if (existingByKey && existingByKey.id !== item.channelId) {
          this.db.prepare(`UPDATE channels SET canonical_key = ? WHERE id = ?`).run(
            `__migrating__:${existingByKey.id}`,
            existingByKey.id
          );
          const mergedName =
            existingByKey.display_name && existingByKey.display_name !== 'Untitled Channel'
              ? existingByKey.display_name
              : item.displayName;
          const mergedGroup =
            existingByKey.group_name && existingByKey.group_name !== 'General'
              ? existingByKey.group_name
              : (item.groupName || 'General');
          const mergedLogo = existingByKey.logo_url || item.logoUrl || null;
          const mergedCountry = existingByKey.country || classified.country || null;
          const mergedLanguage = existingByKey.language || classified.language || null;
          const mergedCategory =
            existingByKey.category && existingByKey.category !== 'General'
              ? existingByKey.category
              : classified.category;
          this.stmts.upsertChannel.run(
            item.channelId,
            item.canonicalKey,
            mergedName,
            mergedGroup,
            mergedLogo,
            mergedCountry,
            mergedLanguage,
            mergedCategory,
            existingByKey.created_at || nowIso,
            nowIso
          );
          this.db.prepare(`UPDATE sources SET channel_id = ? WHERE channel_id = ?`).run(
            item.channelId,
            existingByKey.id
          );
          this.db.prepare(`DELETE FROM channels WHERE id = ?`).run(existingByKey.id);
        } else {
          this.stmts.upsertChannel.run(
            item.channelId,
            item.canonicalKey,
            item.displayName,
            item.groupName || 'General',
            item.logoUrl || null,
            classified.country || null,
            classified.language || null,
            classified.category || 'General',
            nowIso,
            nowIso
          );
        }
        const row = this.stmts.upsertSource.get(
          item.channelId,
          item.url,
          item.originType || 'local_doc',
          item.parentSourceId ?? null,
          item.sourceFile || null,
          item.rawName,
          item.rawGroup || null,
          item.rawTvgId || null,
          item.rawTvgName || null,
          item.rawLogo || null,
          item.rawCountry || null,
          item.rawLanguage || null,
          item.headers ? JSON.stringify(item.headers) : null,
          nowIso,
          nowIso
        );
        saved.push({ sourceId: row.id, channelId: item.channelId, url: item.url });
      }
      return saved;
    });
  }

  createScan({ trigger = 'manual', totalUrls = 0, httpConcurrency, playbackConcurrency, startedAt = new Date().toISOString() }) {
    // Snapshot which sources were already active BEFORE Phase A runs so mid-scan
    // promotions cannot inflate previouslyActiveTested in Phase B's circuit breaker.
    const activeRows = this.db.prepare(`SELECT id FROM sources WHERE is_active = 1`).all();
    const row = this.stmts.createScan.get(
      trigger,
      startedAt,
      totalUrls,
      httpConcurrency ?? this.config.httpConcurrency,
      playbackConcurrency ?? this.config.playbackConcurrency
    );
    this._scanBaselineActiveIds.set(row.id, new Set(activeRows.map((r) => r.id)));
    return row.id;
  }

  /**
   * Phase A: Batch write probe observations into scan_results.
   * Never deactivates any source mid-scan; optionally promotes passing streams immediately.
   */
  recordScanResultsBatch(scanId, observations, { promotePassing = true } = {}) {
    if (!observations || observations.length === 0) return;
    const minStage = this.config.minServeStage;

    this.runInTransaction(() => {
      for (const obs of observations) {
        const checkedAt = obs.checkedAt || new Date().toISOString();
        this.stmts.upsertScanResult.run(
          scanId,
          obs.sourceId,
          obs.stage,
          obs.sourceType || 'unknown',
          obs.latencyMs ?? null,
          obs.resolution || null,
          obs.videoCodec || null,
          obs.audioCodec || null,
          obs.error || null,
          checkedAt
        );

        if (
          promotePassing &&
          obs.sourceType !== 'iptv_playlist' &&
          meetsServeThreshold(obs.stage, minStage)
        ) {
          this.stmts.promotePassingSource.run(
            obs.stage,
            obs.sourceType || 'direct_media',
            obs.latencyMs ?? null,
            obs.resolution || null,
            obs.videoCodec || null,
            obs.audioCodec || null,
            checkedAt,
            obs.stage,
            checkedAt,
            checkedAt,
            obs.sourceId
          );
        }
      }
    });
  }

  recordHostStatsBatch(statsEntries, nowIso = new Date().toISOString()) {
    if (!statsEntries || statsEntries.length === 0) return;
    this.runInTransaction(() => {
      for (const s of statsEntries) {
        this.stmts.upsertHostStat.run(
          s.hostname,
          s.totalRequests || 0,
          s.successCount || 0,
          s.timeouts || 0,
          s.rateLimited429 || 0,
          s.connResets || 0,
          s.ssrfBlocked || 0,
          s.avgLatencyMs ?? null,
          s.backoffUntil || null,
          nowIso
        );
      }
    });
  }

  failScan(scanId, reason, nowIso = new Date().toISOString()) {
    this._scanBaselineActiveIds.delete(scanId);
    this.stmts.markScanFailed.run(nowIso, reason, scanId);
  }

  /**
   * Phase B: Idempotent, logically transactional scan evaluation & commit.
   * Moves `running -> evaluating`, then in ONE atomic SQLite transaction
   * evaluates circuit breaker, applies presence/failure/grace decisions, and
   * marks scan `committed` or `degraded_preserved`.
   */
  finalizeScan(scanId, options = {}) {
    const nowIso = options.nowIso || new Date().toISOString();
    const docSnapshotComplete = Boolean(options.docSnapshotComplete);
    const remoteExpansionComplete = options.remoteExpansionComplete ?? true;
    const expansionDiagnosticsJson = options.expansionDiagnostics
      ? JSON.stringify(options.expansionDiagnostics)
      : null;
    const seenLocalSourceIds = new Set(options.seenLocalSourceIds || []);
    const completedRemoteParentMap = options.completedRemoteParentMap || new Map(); // parentId -> Set(childSourceIds)
    const minServeStage = this.config.minServeStage;
    const maxFails = this.config.maxConsecutiveFails;
    const graceMin = this.config.graceWindowMinutes;
    const cbRatio = this.config.circuitBreakerFailureRatio;
    const cbMinActive = this.config.circuitBreakerMinActive;

    // Transition running -> evaluating. If already evaluating/committed/etc., do not double-apply.
    const claimed = this.stmts.markScanEvaluating.run(scanId);
    if (claimed.changes === 0) {
      this._scanBaselineActiveIds.delete(scanId);
      const existing = this.stmts.getScanById.get(scanId);
      return { alreadyFinalized: true, status: existing?.status || 'missing' };
    }

    const baselineActiveIds = this._scanBaselineActiveIds.get(scanId) || null;
    this._scanBaselineActiveIds.delete(scanId);

    return this.runInTransaction(() => {
      const staged = this.stmts.getScanResultsForScan.all(scanId);

      // Compute funnel counts and circuit-breaker metrics from staged observations
      let reachableCount = 0;
      let playlistCount = 0;
      let mediaCount = 0;
      let playableCount = 0;
      let iptvPlaylistCount = 0;
      let deadCount = 0;

      let previouslyActiveTested = 0;
      let previouslyActiveFailed = 0;

      for (const row of staged) {
        if (row.observed_source_type === 'iptv_playlist') {
          iptvPlaylistCount += 1;
        }
        const rank = STAGE_RANK[row.observed_stage] ?? 0;
        if (rank >= 1) reachableCount += 1;
        if (rank >= 2) playlistCount += 1;
        if (rank >= 3) mediaCount += 1;
        if (rank >= 4) playableCount += 1;
        if (rank === 0) deadCount += 1;

        const wasPreviouslyActive = baselineActiveIds
          ? baselineActiveIds.has(row.source_id)
          : row.prev_is_active === 1;
        if (wasPreviouslyActive && row.observed_source_type !== 'iptv_playlist') {
          previouslyActiveTested += 1;
          if (!meetsServeThreshold(row.observed_stage, minServeStage)) {
            previouslyActiveFailed += 1;
          }
        }
      }

      const failureRatio = previouslyActiveTested > 0
        ? previouslyActiveFailed / previouslyActiveTested
        : 0;

      const circuitTripped =
        Boolean(options.forceDegraded) ||
        (previouslyActiveTested >= cbMinActive && failureRatio >= cbRatio);

      if (circuitTripped) {
        const note = options.notes ||
          `Circuit breaker preserved last-known-good catalog (${previouslyActiveFailed}/${previouslyActiveTested} previously active sources failed, ratio=${failureRatio.toFixed(2)}).`;
        this.stmts.updateScanFinal.run(
          'degraded_preserved',
          nowIso,
          docSnapshotComplete ? 1 : 0,
          remoteExpansionComplete ? 1 : 0,
          options.totalUrls ?? staged.length,
          staged.length,
          reachableCount,
          playlistCount,
          mediaCount,
          playableCount,
          iptvPlaylistCount,
          deadCount,
          0,
          options.linksPerSec ?? null,
          options.elDelayP99Ms ?? null,
          note,
          expansionDiagnosticsJson,
          scanId
        );
        return {
          alreadyFinalized: false,
          status: 'degraded_preserved',
          circuitTripped: true,
          deactivatedCount: 0,
          counts: {
            tested: staged.length,
            reachableCount,
            playlistCount,
            mediaCount,
            playableCount,
            iptvPlaylistCount,
            deadCount
          }
        };
      }

      // Healthy scan: first update present_in_doc ONLY for complete snapshots
      if (docSnapshotComplete) {
        const allLocal = this.db
          .prepare(`SELECT id, present_in_doc, missing_since FROM sources WHERE origin_type = 'local_doc'`)
          .all();
        const markPresentStmt = this.db.prepare(
          `UPDATE sources SET present_in_doc = 1, missing_since = NULL, updated_at = ? WHERE id = ?`
        );
        const markMissingStmt = this.db.prepare(
          `UPDATE sources SET present_in_doc = 0, missing_since = COALESCE(missing_since, ?), updated_at = ? WHERE id = ?`
        );
        for (const s of allLocal) {
          if (seenLocalSourceIds.has(s.id)) {
            if (s.present_in_doc === 0) markPresentStmt.run(nowIso, s.id);
          } else {
            markMissingStmt.run(nowIso, nowIso, s.id);
          }
        }

        // Cascade absence to remote_m3u descendants whose ancestor playlist is no longer
        // present in doc/ (or was deleted), so removed portals do not orphan children forever.
        this.db.prepare(`
          WITH RECURSIVE reachable_sources(id) AS (
            SELECT id FROM sources WHERE origin_type = 'local_doc' AND present_in_doc = 1
            UNION
            SELECT s.id
            FROM sources s
            JOIN reachable_sources rs ON s.parent_source_id = rs.id
            WHERE s.origin_type = 'remote_m3u' AND s.present_in_doc = 1
          )
          UPDATE sources
          SET present_in_doc = 0,
              missing_since = COALESCE(missing_since, ?),
              updated_at = ?
          WHERE origin_type = 'remote_m3u'
            AND present_in_doc = 1
            AND id NOT IN (SELECT id FROM reachable_sources)
        `).run(nowIso, nowIso);
      }

      // Update present_in_doc ONLY for remote playlists whose expansion completed cleanly
      if (completedRemoteParentMap.size > 0) {
        const getChildrenStmt = this.db.prepare(
          `SELECT id, present_in_doc FROM sources WHERE origin_type = 'remote_m3u' AND parent_source_id = ?`
        );
        const markPresentStmt = this.db.prepare(
          `UPDATE sources SET present_in_doc = 1, missing_since = NULL, updated_at = ? WHERE id = ?`
        );
        const markMissingStmt = this.db.prepare(
          `UPDATE sources SET present_in_doc = 0, missing_since = COALESCE(missing_since, ?), updated_at = ? WHERE id = ?`
        );
        for (const [parentId, seenChildIds] of completedRemoteParentMap.entries()) {
          const children = getChildrenStmt.all(parentId);
          for (const child of children) {
            if (seenChildIds.has(child.id)) {
              if (child.present_in_doc === 0) markPresentStmt.run(nowIso, child.id);
            } else {
              markMissingStmt.run(nowIso, nowIso, child.id);
            }
          }
        }
      }

      // Apply staged verification results
      let deactivatedCount = 0;
      const testedIds = new Set();

      for (const row of staged) {
        testedIds.add(row.source_id);

        if (row.observed_source_type === 'iptv_playlist') {
          this.stmts.updateSourceAsPlaylist.run(
            row.observed_stage,
            row.latency_ms ?? null,
            row.error || null,
            row.checked_at,
            nowIso,
            row.source_id
          );
          if (row.prev_is_active === 1) deactivatedCount += 1;
          continue;
        }

        if (meetsServeThreshold(row.observed_stage, minServeStage)) {
          this.stmts.updateSourceOnPass.run(
            row.observed_stage,
            row.observed_source_type || 'direct_media',
            row.latency_ms ?? null,
            row.resolution || null,
            row.video_codec || null,
            row.audio_codec || null,
            row.checked_at,
            row.observed_stage,
            row.checked_at,
            nowIso,
            row.source_id
          );
        } else {
          const nextFailures = (row.prev_failures || 0) + 1;
          let nextActive = 0;

          if (row.prev_is_active === 1) {
            // For sources activated under MIN_SERVE_STAGE=valid_media, playable_verified_at
            // may be NULL; fall back to the last passing observation so grace still applies.
            let lastVerifiedAt = row.prev_playable_verified_at;
            if (!lastVerifiedAt) {
              const lastPass = this.db.prepare(`
                SELECT MAX(checked_at) AS checked_at
                FROM scan_results
                WHERE source_id = ? AND observed_stage IN ('playable', 'valid_media')
              `).get(row.source_id);
              lastVerifiedAt = lastPass?.checked_at || null;
            }
            const minsSincePlayable = minutesBetween(lastVerifiedAt, nowIso);
            const exceededFails = nextFailures >= maxFails;
            const exceededGrace = minsSincePlayable >= graceMin;
            // Preserve last-known-good until BOTH fail count AND grace window are exceeded
            if (exceededFails && exceededGrace) {
              nextActive = 0;
              deactivatedCount += 1;
            } else {
              nextActive = 1;
            }
          }

          this.stmts.updateSourceOnFail.run(
            row.observed_stage,
            row.observed_source_type || 'unknown',
            row.observed_source_type || 'unknown',
            nextActive,
            row.latency_ms ?? null,
            nextFailures,
            row.error || null,
            row.checked_at,
            nowIso,
            row.source_id
          );
        }
      }

      // Evaluate sources absent from doc/ (orthogonal to stage; governed by REMOVED_FROM_DOC_POLICY)
      const missingActive = this.db
        .prepare(`SELECT id, missing_since FROM sources WHERE present_in_doc = 0 AND is_active = 1`)
        .all();
      const deactivateMissingStmt = this.db.prepare(
        `UPDATE sources SET is_active = 0, updated_at = ? WHERE id = ?`
      );
      for (const s of missingActive) {
        if (this.config.removedFromDocPolicy === 'immediate') {
          deactivateMissingStmt.run(nowIso, s.id);
          deactivatedCount += 1;
        } else {
          const minsMissing = minutesBetween(s.missing_since, nowIso);
          if (minsMissing >= graceMin) {
            deactivateMissingStmt.run(nowIso, s.id);
            deactivatedCount += 1;
          }
        }
      }

      this.stmts.updateScanFinal.run(
        'committed',
        nowIso,
        docSnapshotComplete ? 1 : 0,
        remoteExpansionComplete ? 1 : 0,
        options.totalUrls ?? staged.length,
        staged.length,
        reachableCount,
        playlistCount,
        mediaCount,
        playableCount,
        iptvPlaylistCount,
        deadCount,
        deactivatedCount,
        options.linksPerSec ?? null,
        options.elDelayP99Ms ?? null,
        options.notes || null,
        expansionDiagnosticsJson,
        scanId
      );

      this._cleanupNonLiveActiveSourcesInTx(nowIso);

      if (this.config.scanResultsKeepScans > 0) {
        this._pruneOldScanResultsInTx(this.config.scanResultsKeepScans);
      }

      return {
        alreadyFinalized: false,
        status: 'committed',
        circuitTripped: false,
        deactivatedCount,
        counts: {
          tested: staged.length,
          reachableCount,
          playlistCount,
          mediaCount,
          playableCount,
          iptvPlaylistCount,
          deadCount
        }
      };
    });
  }

  _pruneOldScanResultsInTx(keepScans = 20) {
    const keep = Math.max(1, Number.parseInt(keepScans, 10) || 20);
    const info = this.db.prepare(`
      DELETE FROM scan_results
      WHERE scan_id NOT IN (
        SELECT id FROM scans ORDER BY id DESC LIMIT ?
      )
    `).run(keep);
    return info.changes;
  }

  pruneOldScanResults(keepScans = this.config.scanResultsKeepScans || 20) {
    return this.runInTransaction(() => this._pruneOldScanResultsInTx(keepScans));
  }

  _activeVideoClause(alias = 's') {
    const clauses = [];
    if (this.config.requireVideoStream !== false) {
      // Exclude streams ffprobe explicitly identified as audio-only (audio present, no video)
      clauses.push(`NOT (${alias}.video_codec IS NULL AND ${alias}.audio_codec IS NOT NULL)`);
    }
    if (this.config.filterVodInLiveTv !== false) {
      clauses.push(`LOWER(${alias}.url) NOT LIKE '%.mp4%'`);
      clauses.push(`LOWER(${alias}.url) NOT LIKE '%.mkv%'`);
      clauses.push(`LOWER(${alias}.url) NOT LIKE '%.avi%'`);
      clauses.push(`LOWER(${alias}.url) NOT LIKE '%/movie/%'`);
      clauses.push(`LOWER(${alias}.url) NOT LIKE '%/series/%'`);
    }
    if (this.config.filterPromoDividers !== false) {
      clauses.push(`LOWER(${alias}.url) NOT LIKE '%/brand/intro/%'`);
    }
    const minH = Number(this.config.minLiveHeight) || 0;
    if (minH > 0) {
      const normRes = `REPLACE(LOWER(${alias}.resolution), '×', 'x')`;
      const parsedHeight = `CASE WHEN INSTR(${normRes}, 'x') > 0 THEN CAST(SUBSTR(${normRes}, INSTR(${normRes}, 'x') + 1) AS INTEGER) ELSE CAST(${alias}.resolution AS INTEGER) END`;
      clauses.push(`(${alias}.resolution IS NULL OR ${alias}.resolution = '' OR ${parsedHeight} >= ${Math.floor(minH)})`);
    }
    return clauses.length > 0 ? ` AND ${clauses.join(' AND ')}` : '';
  }

  _activeChannelClause(alias = 'c', { respectHiddenGroups = true } = {}) {
    const clauses = [];
    if (this.config.filterPromoDividers !== false) {
      clauses.push(`NOT (${alias}.display_name LIKE '###%' OR ${alias}.display_name LIKE '===%' OR ${alias}.display_name LIKE '---%' OR ${alias}.display_name LIKE '***%')`);
    }
    if (respectHiddenGroups) {
      clauses.push(`NOT EXISTS (SELECT 1 FROM hidden_groups hg WHERE hg.group_name = ${alias}.group_name)`);
    }
    return clauses.length > 0 ? ` AND ${clauses.join(' AND ')}` : '';
  }

  /**
   * Deactivates active sources that violate current Live TV hygiene rules
   * (audio-only, VOD-in-LiveTV, or promo dividers) so summary counts and doc
   * exports stay accurate without waiting for a full scan.
   */
  _cleanupNonLiveActiveSourcesInTx(nowIso = new Date().toISOString()) {
    const badClauses = [];
    if (this.config.requireVideoStream !== false) {
      badClauses.push(`(s.video_codec IS NULL AND s.audio_codec IS NOT NULL)`);
    }
    if (this.config.filterVodInLiveTv !== false) {
      badClauses.push(`(LOWER(s.url) LIKE '%.mp4%' OR LOWER(s.url) LIKE '%.mkv%' OR LOWER(s.url) LIKE '%.avi%' OR LOWER(s.url) LIKE '%/movie/%' OR LOWER(s.url) LIKE '%/series/%')`);
    }
    if (this.config.filterPromoDividers !== false) {
      badClauses.push(`(LOWER(s.url) LIKE '%/brand/intro/%' OR EXISTS (SELECT 1 FROM channels c WHERE c.id = s.channel_id AND (c.display_name LIKE '###%' OR c.display_name LIKE '===%' OR c.display_name LIKE '---%' OR c.display_name LIKE '***%')))`);
    }
    if (badClauses.length === 0) return 0;
    const info = this.db.prepare(`
      UPDATE sources
      SET is_active = 0, updated_at = ?
      WHERE id IN (
        SELECT s.id FROM sources s
        WHERE s.is_active = 1 AND (${badClauses.join(' OR ')})
      )
    `).run(nowIso);
    return info.changes;
  }

  cleanupNonLiveActiveSources() {
    return this.runInTransaction(() => this._cleanupNonLiveActiveSourcesInTx());
  }

  setSourceHlsSiblingOk(sourceId, ok) {
    const val = ok == null ? null : ok ? 1 : 0;
    this.db.prepare(`UPDATE sources SET hls_sibling_ok = ? WHERE id = ?`).run(val, sourceId);
  }

  getLatestCommittedScan() {
    return this.db.prepare(`
      SELECT id, trigger, started_at, finished_at, status, doc_snapshot_complete
      FROM scans
      WHERE status = 'committed'
      ORDER BY id DESC
      LIMIT 1
    `).get() || null;
  }

  // ---- Favorites, Hidden Groups & Persistent Activity Log ----

  setChannelFavorite(channelId, favorite) {
    const exists = this.db.prepare(`SELECT id FROM channels WHERE id = ?`).get(channelId);
    if (!exists) return null;
    if (favorite) {
      this.db.prepare(`
        INSERT INTO favorite_channels (channel_id, pinned_at) VALUES (?, ?)
        ON CONFLICT(channel_id) DO UPDATE SET pinned_at = excluded.pinned_at
      `).run(channelId, new Date().toISOString());
    } else {
      this.db.prepare(`DELETE FROM favorite_channels WHERE channel_id = ?`).run(channelId);
    }
    return { channelId, favorite: Boolean(favorite) };
  }

  listGroupsWithStats() {
    const videoClause = this._activeVideoClause('s');
    const promoClause = this._activeChannelClause('c', { respectHiddenGroups: false });
    return this.db.prepare(`
      SELECT c.group_name AS group_name,
             COUNT(DISTINCT c.id) AS channels,
             COUNT(s.id) AS streams,
             CASE WHEN hg.group_name IS NOT NULL THEN 1 ELSE 0 END AS is_hidden
      FROM channels c
      JOIN sources s ON s.channel_id = c.id AND s.is_active = 1${videoClause}
      LEFT JOIN hidden_groups hg ON hg.group_name = c.group_name
      WHERE 1=1${promoClause}
      GROUP BY c.group_name
      ORDER BY is_hidden ASC, channels DESC, c.group_name COLLATE NOCASE ASC
    `).all().map((r) => ({
      group: r.group_name,
      channels: r.channels,
      streams: r.streams,
      hidden: r.is_hidden === 1
    }));
  }

  setGroupHidden(groupName, hidden) {
    const name = String(groupName || '').trim();
    if (!name) return null;
    if (hidden) {
      this.db.prepare(`
        INSERT INTO hidden_groups (group_name, hidden_at) VALUES (?, ?)
        ON CONFLICT(group_name) DO UPDATE SET hidden_at = excluded.hidden_at
      `).run(name, new Date().toISOString());
    } else {
      this.db.prepare(`DELETE FROM hidden_groups WHERE group_name = ?`).run(name);
    }
    return { group: name, hidden: Boolean(hidden) };
  }

  appendActivity(message, level = 'info') {
    const at = new Date().toISOString();
    this.db.prepare(`INSERT INTO activity_log (at, level, message) VALUES (?, ?, ?)`).run(
      at,
      String(level || 'info'),
      String(message || '')
    );
    // Keep table bounded to last 200 entries
    this.db.prepare(`
      DELETE FROM activity_log
      WHERE id NOT IN (SELECT id FROM activity_log ORDER BY id DESC LIMIT 200)
    `).run();
    return { at, level, message };
  }

  getRecentActivity(limit = 50) {
    const safeLimit = Math.max(1, Math.min(200, Number.parseInt(limit, 10) || 50));
    return this.db.prepare(`
      SELECT at, level, message FROM activity_log ORDER BY id DESC LIMIT ?
    `).all(safeLimit);
  }

  // ---- Stremio Protocol Read Queries (Indexed & Bounded) ----

  getActiveGenres() {
    const videoClause = this._activeVideoClause('s');
    const channelClause = this._activeChannelClause('c', { respectHiddenGroups: true });
    return this.db
      .prepare(`
        SELECT DISTINCT c.group_name
        FROM channels c
        WHERE EXISTS (
          SELECT 1 FROM sources s WHERE s.channel_id = c.id AND s.is_active = 1${videoClause}
        )${channelClause}
        ORDER BY c.group_name COLLATE NOCASE ASC
      `)
      .all()
      .map((r) => r.group_name);
  }

  getActiveCategories() {
    const videoClause = this._activeVideoClause('s');
    const channelClause = this._activeChannelClause('c', { respectHiddenGroups: true });
    return this.db
      .prepare(`
        SELECT COALESCE(NULLIF(c.category, ''), 'General') AS name, COUNT(*) AS count
        FROM channels c
        WHERE EXISTS (
          SELECT 1 FROM sources s WHERE s.channel_id = c.id AND s.is_active = 1${videoClause}
        )${channelClause}
        GROUP BY name
        ORDER BY count DESC, name COLLATE NOCASE ASC
      `)
      .all();
  }

  getActiveCountries() {
    const videoClause = this._activeVideoClause('s');
    const channelClause = this._activeChannelClause('c', { respectHiddenGroups: true });
    return this.db
      .prepare(`
        SELECT c.country AS code, COUNT(*) AS count
        FROM channels c
        WHERE c.country IS NOT NULL AND c.country <> ''
          AND EXISTS (
            SELECT 1 FROM sources s WHERE s.channel_id = c.id AND s.is_active = 1${videoClause}
          )${channelClause}
        GROUP BY c.country
        ORDER BY count DESC, c.country ASC
      `)
      .all()
      .map((r) => {
        const info = getCountryDisplay(r.code);
        return {
          code: r.code,
          name: info?.name || r.code,
          flag: info?.flag || '',
          count: r.count
        };
      });
  }

  getActiveLanguages() {
    const videoClause = this._activeVideoClause('s');
    const channelClause = this._activeChannelClause('c', { respectHiddenGroups: true });
    return this.db
      .prepare(`
        SELECT c.language AS name, COUNT(*) AS count
        FROM channels c
        WHERE c.language IS NOT NULL AND c.language <> ''
          AND EXISTS (
            SELECT 1 FROM sources s WHERE s.channel_id = c.id AND s.is_active = 1${videoClause}
          )${channelClause}
        GROUP BY c.language
        ORDER BY count DESC, c.language COLLATE NOCASE ASC
      `)
      .all();
  }

  getChannelFacets({ includeHidden = false } = {}) {
    const videoClause = this._activeVideoClause('s');
    const channelClause = this._activeChannelClause('c', { respectHiddenGroups: !includeHidden });
    const activeFilter = `EXISTS (SELECT 1 FROM sources s WHERE s.channel_id = c.id AND s.is_active = 1${videoClause})${channelClause}`;

    const countries = this.db
      .prepare(`
        SELECT c.country AS code, COUNT(*) AS count
        FROM channels c
        WHERE c.country IS NOT NULL AND c.country <> '' AND ${activeFilter}
        GROUP BY c.country
        ORDER BY count DESC, c.country ASC
      `)
      .all()
      .map((r) => {
        const info = getCountryDisplay(r.code);
        return { code: r.code, name: info?.name || r.code, flag: info?.flag || '', count: r.count };
      });

    const languages = this.db
      .prepare(`
        SELECT c.language AS name, COUNT(*) AS count
        FROM channels c
        WHERE c.language IS NOT NULL AND c.language <> '' AND ${activeFilter}
        GROUP BY c.language
        ORDER BY count DESC, c.language COLLATE NOCASE ASC
      `)
      .all();

    const categories = this.db
      .prepare(`
        SELECT COALESCE(NULLIF(c.category, ''), 'General') AS name, COUNT(*) AS count
        FROM channels c
        WHERE ${activeFilter}
        GROUP BY name
        ORDER BY count DESC, name COLLATE NOCASE ASC
      `)
      .all();

    const normRes = `REPLACE(LOWER(sm_q.resolution), '×', 'x')`;
    const parsedHeight = `CASE WHEN INSTR(${normRes}, 'x') > 0 THEN CAST(SUBSTR(${normRes}, INSTR(${normRes}, 'x') + 1) AS INTEGER) ELSE CAST(sm_q.resolution AS INTEGER) END`;
    const qualityRow = this.db
      .prepare(`
        SELECT
          SUM(CASE WHEN max_h >= 2000 THEN 1 ELSE 0 END) AS uhd,
          SUM(CASE WHEN max_h >= 1000 THEN 1 ELSE 0 END) AS fhd,
          SUM(CASE WHEN max_h >= 680 THEN 1 ELSE 0 END) AS hd
        FROM (
          SELECT c.id,
                 MAX(CASE WHEN sm_q.resolution IS NOT NULL AND sm_q.resolution <> '' THEN ${parsedHeight} ELSE 0 END) AS max_h
          FROM channels c
          JOIN sources sm_q ON sm_q.channel_id = c.id AND sm_q.is_active = 1${this._activeVideoClause('sm_q')}
          WHERE ${activeFilter}
          GROUP BY c.id
        )
      `)
      .get();

    return {
      countries,
      languages,
      categories,
      qualities: {
        '4k': Number(qualityRow?.uhd) || 0,
        '1080p': Number(qualityRow?.fhd) || 0,
        '720p': Number(qualityRow?.hd) || 0
      }
    };
  }

  queryActiveCatalog({
    genre = null,
    category = null,
    country = null,
    language = null,
    sort = 'default',
    search = null,
    skip = 0,
    limit = 100
  } = {}) {
    const safeSkip = Math.max(0, Number.parseInt(skip, 10) || 0);
    const safeLimit = Math.max(1, Math.min(200, Number.parseInt(limit, 10) || 100));
    const videoClause = this._activeVideoClause('s');
    const mirrorVideoClause = this._activeVideoClause('sm');
    const channelClause = this._activeChannelClause('c', { respectHiddenGroups: true });

    const where = [
      `EXISTS (SELECT 1 FROM sources s WHERE s.channel_id = c.id AND s.is_active = 1${videoClause})${channelClause}`
    ];
    const params = [];

    if (genre) {
      where.push(`c.group_name = ?`);
      params.push(genre);
    }
    if (category) {
      where.push(`COALESCE(NULLIF(c.category, ''), 'General') = ?`);
      params.push(category);
    }
    if (country) {
      where.push(`c.country = ?`);
      params.push(String(country).trim().toUpperCase());
    }
    if (language) {
      where.push(`LOWER(c.language) = LOWER(?)`);
      params.push(String(language).trim());
    }

    if (search) {
      const ftsQuery = buildFtsQuery(search);
      const pattern = `%${escapeLikePattern(search.toLowerCase())}%`;
      if (ftsQuery) {
        where.push(`(
          c.rowid IN (SELECT rowid FROM channels_fts WHERE channels_fts MATCH ?)
          OR LOWER(c.display_name) LIKE ? ESCAPE '\\'
          OR EXISTS (
            SELECT 1 FROM sources sm
            WHERE sm.channel_id = c.id AND sm.is_active = 1${mirrorVideoClause}
              AND (LOWER(sm.raw_name) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(sm.raw_group, '')) LIKE ? ESCAPE '\\')
          )
        )`);
        params.push(ftsQuery, pattern, pattern, pattern);
      } else {
        where.push(`(
          LOWER(c.display_name) LIKE ? ESCAPE '\\'
          OR LOWER(c.group_name) LIKE ? ESCAPE '\\'
          OR EXISTS (
            SELECT 1 FROM sources sm
            WHERE sm.channel_id = c.id AND sm.is_active = 1${mirrorVideoClause}
              AND (LOWER(sm.raw_name) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(sm.raw_group, '')) LIKE ? ESCAPE '\\')
          )
        )`);
        params.push(pattern, pattern, pattern, pattern);
      }
    }

    let orderSql = `CASE WHEN fc.channel_id IS NOT NULL THEN 0 ELSE 1 END ASC, c.display_name COLLATE NOCASE ASC, c.id ASC`;
    if (sort === 'newest') {
      orderSql = `c.created_at DESC, c.id DESC`;
    } else if (sort === 'popular') {
      orderSql = `
        CASE WHEN fc.channel_id IS NOT NULL THEN 0 ELSE 1 END ASC,
        COALESCE((SELECT SUM(q.play_successes) FROM sources sp JOIN source_qos q ON q.source_id = sp.id WHERE sp.channel_id = c.id AND sp.is_active = 1), 0) DESC,
        (SELECT COUNT(*) FROM sources sp2 WHERE sp2.channel_id = c.id AND sp2.is_active = 1${this._activeVideoClause('sp2')}) DESC,
        c.display_name COLLATE NOCASE ASC, c.id ASC
      `;
    }

    const sql = `
      SELECT c.id, c.display_name, c.group_name, c.logo_url, c.country, c.language, c.category
      FROM channels c
      LEFT JOIN favorite_channels fc ON fc.channel_id = c.id
      WHERE ${where.join(' AND ')}
      ORDER BY ${orderSql}
      LIMIT ? OFFSET ?
    `;
    params.push(safeLimit, safeSkip);
    return this.db.prepare(sql).all(...params);
  }

  getChannelMeta(channelId) {
    const channel = this.db
      .prepare(`SELECT * FROM channels WHERE id = ?`)
      .get(channelId);
    if (!channel) return null;

    const sources = this.getActiveStreamsForChannel(channelId);
    if (sources.length === 0) return null;

    return { channel, sources };
  }

  getActiveStreamsForChannel(channelId) {
    const videoClause = this._activeVideoClause('sources');
    const rows = this.db
      .prepare(`
        SELECT s.id, s.url, s.raw_name, s.raw_group, s.raw_tvg_id, s.headers_json, s.source_type, s.stage,
               s.latency_ms, s.resolution, s.video_codec, s.audio_codec,
               s.consecutive_failures, s.playable_verified_at, s.present_in_doc, s.hls_sibling_ok,
               q.play_attempts, q.play_successes, q.play_failures, q.failover_events
        FROM sources s
        LEFT JOIN source_qos q ON q.source_id = s.id
        WHERE s.channel_id = ? AND s.is_active = 1${videoClause.replaceAll('sources.', 's.')}
      `)
      .all(channelId);

    const mutedSet = this.getMutedHostSet();
    const isMutedRow = (r) => {
      if (mutedSet.size === 0) return false;
      try { return mutedSet.has(new URL(r.url).hostname.toLowerCase()); } catch { return false; }
    };

    // Prefer non-muted mirrors when available; fall back to muted only if all mirrors are muted
    const unmuted = rows.filter((r) => !isMutedRow(r));
    const candidates = unmuted.length > 0 ? unmuted : rows;

    const qosTier = (r) => {
      const attempts = Number(r.play_attempts) || 0;
      if (attempts < 2) return 0; // Neutral until at least 2 real playbacks
      const successes = Number(r.play_successes) || 0;
      const rate = successes / attempts;
      if (rate >= 0.85) return 1; // Proven reliable
      if (rate <= 0.4) return -1; // Proven flaky
      return 0;
    };

    // Deterministic ranking: freshly verified playable -> QoS proven tier -> higher resolution -> lowest latency -> id
    return candidates.sort((a, b) => {
      const aFresh = a.consecutive_failures === 0 && a.stage === 'playable' ? 0 : 1;
      const bFresh = b.consecutive_failures === 0 && b.stage === 'playable' ? 0 : 1;
      if (aFresh !== bFresh) return aFresh - bFresh;

      const stageDiff = (STAGE_RANK[b.stage] ?? 0) - (STAGE_RANK[a.stage] ?? 0);
      if (stageDiff !== 0) return stageDiff;

      const qosDiff = qosTier(b) - qosTier(a);
      if (qosDiff !== 0) return qosDiff;

      const resDiff = parseResolutionHeight(b.resolution) - parseResolutionHeight(a.resolution);
      if (resDiff !== 0) return resDiff;

      const latA = a.latency_ms ?? Number.MAX_SAFE_INTEGER;
      const latB = b.latency_ms ?? Number.MAX_SAFE_INTEGER;
      if (latA !== latB) return latA - latB;

      return a.id - b.id;
    });
  }

  // ---- Scanner & Dashboard Bounded Queries ----

  getSourcesForScan({ includeRecentlyDead = false, onlyNew = false, deadRecheckHours = 12, nowIso = new Date().toISOString() } = {}) {
    const all = this.db
      .prepare(`
        SELECT id, channel_id, url, origin_type, parent_source_id, raw_name, headers_json,
               source_type, stage, is_active, present_in_doc, last_checked_at, playable_verified_at
        FROM sources
        WHERE present_in_doc = 1
        ORDER BY is_active DESC, last_checked_at ASC NULLS FIRST, id ASC
      `)
      .all();

    // Compute exact nesting depth from parent_source_id chains so nested playlists do not
    // reset back to depth 1 across scans.
    const parentById = new Map(all.map((s) => [s.id, { parentId: s.parent_source_id, originType: s.origin_type }]));
    const depthMemo = new Map();
    const resolveDepth = (id) => {
      if (depthMemo.has(id)) return depthMemo.get(id);
      const visiting = new Set();
      let cur = id;
      let depth = 0;
      while (cur != null && !visiting.has(cur)) {
        visiting.add(cur);
        const node = parentById.get(cur);
        if (!node || node.originType !== 'remote_m3u') break;
        depth += 1;
        cur = node.parentId;
      }
      depthMemo.set(id, depth);
      return depth;
    };
    for (const s of all) {
      s.depth = s.origin_type === 'remote_m3u' ? Math.max(1, resolveDepth(s.id)) : 0;
    }

    // Skip provider hosts currently in maintenance (muted) so scans don't hammer or deactivate them
    const mutedHosts = this.getMutedHostSet();
    const unmuted = mutedHosts.size === 0
      ? all
      : all.filter((s) => {
          try { return !mutedHosts.has(new URL(s.url).hostname.toLowerCase()); } catch { return true; }
        });

    if (onlyNew) {
      return unmuted.filter((s) => !s.last_checked_at);
    }

    if (includeRecentlyDead || deadRecheckHours <= 0) return unmuted;

    const cutoffMs = Date.parse(nowIso) - (deadRecheckHours * 3600 * 1000);
    return unmuted.filter((s) => {
      if (s.is_active === 1 || !s.last_checked_at) return true;
      if (s.stage !== 'dead') return true;
      const checkedMs = Date.parse(s.last_checked_at);
      return !Number.isFinite(checkedMs) || checkedMs <= cutoffMs;
    });
  }

  /**
   * Returns URLs of present_in_doc sources skipped by `getSourcesForScan` due to
   * the dead recheck window so remote playlist expansion does not re-queue them.
   */
  getRecentlyDeadUrls({ deadRecheckHours = 12, nowIso = new Date().toISOString() } = {}) {
    if (deadRecheckHours <= 0) return new Map();
    const cutoffMs = Date.parse(nowIso) - (deadRecheckHours * 3600 * 1000);
    const rows = this.db
      .prepare(`
        SELECT id, url, last_checked_at
        FROM sources
        WHERE present_in_doc = 1 AND is_active = 0 AND stage = 'dead' AND last_checked_at IS NOT NULL
      `)
      .all();
    const skipped = new Map();
    for (const r of rows) {
      const checkedMs = Date.parse(r.last_checked_at);
      if (Number.isFinite(checkedMs) && checkedMs > cutoffMs) {
        skipped.set(r.url, r.id);
      }
    }
    return skipped;
  }

  getSummaryCounts() {
    const sourcesRow = this.db.prepare(`
      SELECT
        COUNT(*) AS total_sources,
        SUM(CASE WHEN present_in_doc = 1 THEN 1 ELSE 0 END) AS present_sources,
        SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END) AS active_sources,
        SUM(CASE WHEN stage = 'playable' THEN 1 ELSE 0 END) AS playable_sources,
        SUM(CASE WHEN stage = 'valid_media' THEN 1 ELSE 0 END) AS valid_media_sources,
        SUM(CASE WHEN stage = 'valid_playlist' THEN 1 ELSE 0 END) AS valid_playlist_sources,
        SUM(CASE WHEN stage = 'reachable' THEN 1 ELSE 0 END) AS reachable_sources,
        SUM(CASE WHEN stage = 'dead' THEN 1 ELSE 0 END) AS dead_sources,
        SUM(CASE WHEN source_type = 'iptv_playlist' THEN 1 ELSE 0 END) AS iptv_playlists
      FROM sources
    `).get();

    const videoClause = this._activeVideoClause('s');
    const channelClause = this._activeChannelClause('c', { respectHiddenGroups: true });
    const activeSourcesRow = this.db.prepare(`
      SELECT COUNT(*) AS active_sources
      FROM sources s
      JOIN channels c ON c.id = s.channel_id
      WHERE s.is_active = 1${videoClause}${channelClause}
    `).get();
    const channelsRow = this.db.prepare(`
      SELECT COUNT(*) AS active_channels
      FROM channels c
      WHERE EXISTS (SELECT 1 FROM sources s WHERE s.channel_id = c.id AND s.is_active = 1${videoClause})${channelClause}
    `).get();

    return {
      ...sourcesRow,
      active_sources: activeSourcesRow.active_sources,
      active_channels: channelsRow.active_channels
    };
  }

  getProviderBreakdown() {
    const rows = this.db
      .prepare(`SELECT url, channel_id FROM sources WHERE is_active = 1`)
      .all();
    const byHost = new Map();

    for (const row of rows) {
      let hostname = 'invalid';
      try {
        hostname = new URL(row.url).host.toLowerCase();
      } catch {
        // Keep malformed URLs visible in the breakdown instead of hiding active sources.
      }
      const entry = byHost.get(hostname) || { hostname, channelIds: new Set(), activeStreams: 0 };
      entry.channelIds.add(row.channel_id);
      entry.activeStreams += 1;
      byHost.set(hostname, entry);
    }

    return Array.from(byHost.values())
      .map(({ hostname, channelIds, activeStreams }) => ({
        hostname,
        activeChannels: channelIds.size,
        activeStreams
      }))
      .sort((a, b) =>
        b.activeChannels - a.activeChannels ||
        b.activeStreams - a.activeStreams ||
        a.hostname.localeCompare(b.hostname)
      );
  }

  getRecentScans(limit = 15) {
    const safeLimit = Math.max(1, Math.min(50, Number.parseInt(limit, 10) || 15));
    return this.db
      .prepare(`SELECT * FROM scans ORDER BY id DESC LIMIT ?`)
      .all(safeLimit);
  }

  getHostStats(limit = 30) {
    const safeLimit = Math.max(1, Math.min(100, Number.parseInt(limit, 10) || 30));
    return this.db
      .prepare(`
        SELECT * FROM host_stats
        ORDER BY (timeouts + rate_limited_429 + conn_resets + ssrf_blocked) DESC, total_requests DESC
        LIMIT ?
      `)
      .all(safeLimit);
  }

  querySourcesPaginated({ stage = null, sourceType = null, originType = null, activeOnly = false, search = null, errorFilter = null, page = 1, pageSize = 50 } = {}) {
    const safePage = Math.max(1, Number.parseInt(page, 10) || 1);
    const safeSize = Math.max(1, Math.min(100, Number.parseInt(pageSize, 10) || 50));
    const offset = (safePage - 1) * safeSize;

    const where = [];
    const params = [];

    if (stage) {
      where.push(`s.stage = ?`);
      params.push(stage);
    }
    if (sourceType) {
      where.push(`s.source_type = ?`);
      params.push(sourceType);
    }
    if (originType) {
      where.push(`s.origin_type = ?`);
      params.push(originType);
    }
    if (activeOnly) {
      where.push(`s.is_active = 1`);
    }
    if (errorFilter) {
      if (errorFilter.trim().toLowerCase() === 'unknown error') {
        where.push(`(s.last_error IS NULL OR TRIM(s.last_error) = '')`);
      } else {
        const cleaned = errorFilter.replace(/\.{3}$/, '').trim();
        const ep = `%${escapeLikePattern(cleaned.toLowerCase())}%`;
        where.push(`LOWER(COALESCE(s.last_error, '')) LIKE ? ESCAPE '\\'`);
        params.push(ep);
      }
    }
    if (search) {
      const p = `%${escapeLikePattern(search.toLowerCase())}%`;
      where.push(`(LOWER(s.raw_name) LIKE ? ESCAPE '\\' OR LOWER(s.url) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(s.raw_group, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(s.last_error, '')) LIKE ? ESCAPE '\\')`);
      params.push(p, p, p, p);
    }

    const whereClause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = this.db
      .prepare(`SELECT COUNT(*) AS count FROM sources s ${whereClause}`)
      .get(...params).count;

    const items = this.db
      .prepare(`
        SELECT s.id, s.channel_id, s.url, s.origin_type, s.source_file,
               s.raw_name, s.raw_group, s.headers_json, s.source_type, s.stage, s.is_active,
               s.present_in_doc, s.latency_ms, s.resolution, s.video_codec,
               s.audio_codec, s.consecutive_failures, s.last_error,
               s.last_checked_at, s.playable_verified_at
        FROM sources s
        ${whereClause}
        ORDER BY s.is_active DESC, s.latency_ms ASC NULLS LAST, s.id ASC
        LIMIT ? OFFSET ?
      `)
      .all(...params, safeSize, offset);

    return { items, total, page: safePage, pageSize: safeSize };
  }

  getSourceById(id) {
    return this.stmts.getSourceById.get(id) || null;
  }

  /**
   * Paginated Live TV channel browser for the dashboard, including all active mirrors per channel.
   */
  queryChannelsPaginated({
    channelId = null,
    genre = null,
    category = null,
    country = null,
    language = null,
    quality = null,
    sort = 'default',
    search = null,
    page = 1,
    pageSize = 24,
    includeHidden = false,
    favoritesOnly = false,
    minHeight = 0,
    multiMirror = false,
    hasEpg = false
  } = {}) {
    const safePage = Math.max(1, Number.parseInt(page, 10) || 1);
    const safeSize = Math.max(1, Math.min(100, Number.parseInt(pageSize, 10) || 24));
    const offset = (safePage - 1) * safeSize;
    const videoClause = this._activeVideoClause('s');
    const mirrorVideoClause = this._activeVideoClause('sm');
    const channelClause = this._activeChannelClause('c', { respectHiddenGroups: !includeHidden });

    const where = [
      `EXISTS (SELECT 1 FROM sources s WHERE s.channel_id = c.id AND s.is_active = 1${videoClause})${channelClause}`
    ];
    const params = [];

    if (channelId) {
      where.push(`c.id = ?`);
      params.push(String(channelId));
    }

    if (favoritesOnly) {
      where.push(`EXISTS (SELECT 1 FROM favorite_channels fc_f WHERE fc_f.channel_id = c.id)`);
    }

    if (country) {
      where.push(`c.country = ?`);
      params.push(String(country).trim().toUpperCase());
    }
    if (language) {
      where.push(`LOWER(c.language) = LOWER(?)`);
      params.push(String(language).trim());
    }
    if (category) {
      where.push(`COALESCE(NULLIF(c.category, ''), 'General') = ?`);
      params.push(String(category).trim());
    }

    const qNorm = String(quality || '').trim().toLowerCase();
    const qualityMinH = qNorm === '4k' || qNorm === 'uhd' || qNorm === '2160p'
      ? 2000
      : qNorm === '1080p' || qNorm === '1080' || qNorm === 'fhd'
        ? 1000
        : qNorm === '720p' || qNorm === '720' || qNorm === 'hd'
          ? 680
          : 0;
    const safeMinHeight = Math.max(Number.parseInt(minHeight, 10) || 0, qualityMinH);
    if (safeMinHeight > 0) {
      const normRes = `REPLACE(LOWER(sm_h.resolution), '×', 'x')`;
      const parsedHeight = `CASE WHEN INSTR(${normRes}, 'x') > 0 THEN CAST(SUBSTR(${normRes}, INSTR(${normRes}, 'x') + 1) AS INTEGER) ELSE CAST(sm_h.resolution AS INTEGER) END`;
      where.push(`EXISTS (
        SELECT 1 FROM sources sm_h
        WHERE sm_h.channel_id = c.id AND sm_h.is_active = 1${this._activeVideoClause('sm_h')}
          AND sm_h.resolution IS NOT NULL AND sm_h.resolution <> ''
          AND ${parsedHeight} >= ?
      )`);
      params.push(safeMinHeight);
    } else if (qNorm === 'sd') {
      const normRes = `REPLACE(LOWER(sm_h.resolution), '×', 'x')`;
      const parsedHeight = `CASE WHEN INSTR(${normRes}, 'x') > 0 THEN CAST(SUBSTR(${normRes}, INSTR(${normRes}, 'x') + 1) AS INTEGER) ELSE CAST(sm_h.resolution AS INTEGER) END`;
      where.push(`NOT EXISTS (
        SELECT 1 FROM sources sm_h
        WHERE sm_h.channel_id = c.id AND sm_h.is_active = 1${this._activeVideoClause('sm_h')}
          AND sm_h.resolution IS NOT NULL AND sm_h.resolution <> ''
          AND ${parsedHeight} >= 680
      )`);
    }

    if (multiMirror) {
      where.push(`(
        SELECT COUNT(*) FROM sources sm_m
        WHERE sm_m.channel_id = c.id AND sm_m.is_active = 1${this._activeVideoClause('sm_m')}
      ) >= 2`);
    }

    if (hasEpg) {
      const nowMs = Date.now();
      // Must match normalizeEpgKey() in src/checker/xmltvService.js so channel names and stored EPG keys compare equal
      const normKey = (raw) =>
        String(raw || '')
          .toLowerCase()
          .replace(/^[a-z]{2,3}\s*[:|]\s*/i, '')
          .replace(/\b(4k|uhd|fhd|hd|sd|hevc|h265|vip|backup|raw|low)\b/gi, ' ')
          .replace(/[^a-z0-9]+/g, '')
          .trim();
      // Normalize both sides: any legacy/un-normalized stored key still matches
      const activeKeys = new Set(
        this.db
          .prepare(`SELECT DISTINCT channel_key FROM epg_programs WHERE end_ms >= ? AND start_ms <= ?`)
          .all(nowMs - 1800000, nowMs + 12 * 3600000)
          .map((r) => normKey(r.channel_key))
          .filter(Boolean)
      );
      if (activeKeys.size === 0) {
        where.push(`1 = 0`);
      } else {
        const candidateRows = this.db
          .prepare(`
            SELECT c.id, c.display_name, c.epg_tvg_id, s.raw_name, s.raw_tvg_id
            FROM channels c
            JOIN sources s ON s.channel_id = c.id AND s.is_active = 1${this._activeVideoClause('s')}
          `)
          .all();
        const matchedChannelIds = new Set();
        for (const row of candidateRows) {
          if (matchedChannelIds.has(row.id)) continue;
          if (
            activeKeys.has(normKey(row.epg_tvg_id)) ||
            activeKeys.has(normKey(row.display_name)) ||
            activeKeys.has(normKey(row.raw_tvg_id)) ||
            activeKeys.has(normKey(row.raw_name))
          ) {
            matchedChannelIds.add(row.id);
          }
        }
        if (matchedChannelIds.size === 0) {
          where.push(`1 = 0`);
        } else {
          const ids = [...matchedChannelIds];
          where.push(`c.id IN (SELECT value FROM json_each(?))`);
          params.push(JSON.stringify(ids));
        }
      }
    }

    if (genre) {
      where.push(`c.group_name = ?`);
      params.push(genre);
    }
    if (search) {
      const ftsQuery = buildFtsQuery(search);
      const p = `%${escapeLikePattern(search.toLowerCase())}%`;
      if (ftsQuery) {
        where.push(`(
          c.rowid IN (SELECT rowid FROM channels_fts WHERE channels_fts MATCH ?)
          OR LOWER(c.display_name) LIKE ? ESCAPE '\\'
          OR EXISTS (
            SELECT 1 FROM sources sm
            WHERE sm.channel_id = c.id AND sm.is_active = 1${mirrorVideoClause}
              AND (LOWER(sm.raw_name) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(sm.raw_group, '')) LIKE ? ESCAPE '\\')
          )
        )`);
        params.push(ftsQuery, p, p, p);
      } else {
        where.push(`(
          LOWER(c.display_name) LIKE ? ESCAPE '\\'
          OR LOWER(c.group_name) LIKE ? ESCAPE '\\'
          OR EXISTS (
            SELECT 1 FROM sources sm
            WHERE sm.channel_id = c.id AND sm.is_active = 1${mirrorVideoClause}
              AND (LOWER(sm.raw_name) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(sm.raw_group, '')) LIKE ? ESCAPE '\\')
          )
        )`);
        params.push(p, p, p, p);
      }
    }

    const whereSql = `WHERE ${where.join(' AND ')}`;
    const total = this.db
      .prepare(`SELECT COUNT(*) AS count FROM channels c ${whereSql}`)
      .get(...params).count;

    const normResSort = `REPLACE(LOWER(sm_s.resolution), '×', 'x')`;
    const parsedHeightSort = `CASE WHEN INSTR(${normResSort}, 'x') > 0 THEN CAST(SUBSTR(${normResSort}, INSTR(${normResSort}, 'x') + 1) AS INTEGER) ELSE CAST(sm_s.resolution AS INTEGER) END`;
    const activeSubClause = this._activeVideoClause('sm_s');

    const sortNorm = String(sort || 'default').trim().toLowerCase();
    let orderBySql = `
      CASE WHEN fc.channel_id IS NOT NULL THEN 0 ELSE 1 END ASC,
      CASE
        WHEN SUBSTR(LTRIM(c.display_name), 1, 1) BETWEEN 'A' AND 'Z'
          OR SUBSTR(LTRIM(c.display_name), 1, 1) BETWEEN 'a' AND 'z' THEN 0
        WHEN SUBSTR(LTRIM(c.display_name), 1, 1) BETWEEN '0' AND '9' THEN 1
        ELSE 2
      END ASC,
      LTRIM(c.display_name, '#=-_*|•: ') COLLATE NOCASE ASC,
      c.id ASC
    `;
    if (sortNorm === 'popular') {
      orderBySql = `
        CASE WHEN fc.channel_id IS NOT NULL THEN 0 ELSE 1 END ASC,
        play_count DESC,
        mirror_count DESC,
        max_height DESC,
        min_latency ASC,
        c.display_name COLLATE NOCASE ASC,
        c.id ASC
      `;
    } else if (sortNorm === 'quality') {
      orderBySql = `
        max_height DESC,
        mirror_count DESC,
        min_latency ASC,
        c.display_name COLLATE NOCASE ASC,
        c.id ASC
      `;
    } else if (sortNorm === 'latency') {
      orderBySql = `
        min_latency ASC,
        max_height DESC,
        c.display_name COLLATE NOCASE ASC,
        c.id ASC
      `;
    } else if (sortNorm === 'newest') {
      orderBySql = `
        c.created_at DESC,
        c.id DESC
      `;
    } else if (sortNorm === 'alpha') {
      orderBySql = `
        LTRIM(c.display_name, '#=-_*|•: ') COLLATE NOCASE ASC,
        c.id ASC
      `;
    }

    const channels = this.db
      .prepare(`
        SELECT c.id, c.display_name, c.group_name, c.logo_url, c.epg_tvg_id, c.user_edited,
               c.country, c.language, COALESCE(NULLIF(c.category, ''), 'General') AS category, c.created_at,
               CASE WHEN fc.channel_id IS NOT NULL THEN 1 ELSE 0 END AS is_favorite,
               CASE WHEN hg.group_name IS NOT NULL THEN 1 ELSE 0 END AS is_group_hidden,
               COALESCE((
                 SELECT SUM(q.play_successes)
                 FROM sources sm_s JOIN source_qos q ON q.source_id = sm_s.id
                 WHERE sm_s.channel_id = c.id AND sm_s.is_active = 1${activeSubClause}
               ), 0) AS play_count,
               (
                 SELECT COUNT(*)
                 FROM sources sm_s
                 WHERE sm_s.channel_id = c.id AND sm_s.is_active = 1${activeSubClause}
               ) AS mirror_count,
               COALESCE((
                 SELECT MAX(CASE WHEN sm_s.resolution IS NOT NULL AND sm_s.resolution <> '' THEN ${parsedHeightSort} ELSE 0 END)
                 FROM sources sm_s
                 WHERE sm_s.channel_id = c.id AND sm_s.is_active = 1${activeSubClause}
               ), 0) AS max_height,
               COALESCE((
                 SELECT MIN(sm_s.latency_ms)
                 FROM sources sm_s
                 WHERE sm_s.channel_id = c.id AND sm_s.is_active = 1${activeSubClause} AND sm_s.latency_ms IS NOT NULL
               ), 999999) AS min_latency
        FROM channels c
        LEFT JOIN favorite_channels fc ON fc.channel_id = c.id
        LEFT JOIN hidden_groups hg ON hg.group_name = c.group_name
        ${whereSql}
        ORDER BY ${orderBySql}
        LIMIT ? OFFSET ?
      `)
      .all(...params, safeSize, offset);

    const items = channels.map((ch) => {
      const streams = this.getActiveStreamsForChannel(ch.id);
      const best = streams[0] || null;
      const countryInfo = getCountryDisplay(ch.country);
      return {
        id: ch.id,
        name: ch.display_name,
        group: ch.group_name,
        category: ch.category || 'General',
        country: ch.country || null,
        countryName: countryInfo?.name || null,
        countryFlag: countryInfo?.flag || null,
        language: ch.language || null,
        createdAt: ch.created_at || null,
        playCount: Number(ch.play_count) || 0,
        logo: ch.logo_url,
        epgTvgId: ch.epg_tvg_id || null,
        userEdited: ch.user_edited === 1,
        isFavorite: ch.is_favorite === 1,
        isGroupHidden: ch.is_group_hidden === 1,
        streamCount: streams.length,
        bestSourceId: best?.id || null,
        bestResolution: best?.resolution || null,
        bestLatencyMs: best?.latency_ms ?? null,
        bestVideoCodec: best?.video_codec || null,
        bestAudioCodec: best?.audio_codec || null,
        bestSourceType: best?.source_type || null,
        inGrace: streams.every((s) => s.consecutive_failures > 0 || s.present_in_doc === 0),
        streams: streams.map((s) => ({
          id: s.id,
          rawName: s.raw_name,
          rawTvgId: s.raw_tvg_id || null,
          url: s.url,
          sourceType: s.source_type,
          stage: s.stage,
          resolution: s.resolution,
          videoCodec: s.video_codec,
          audioCodec: s.audio_codec,
          latencyMs: s.latency_ms,
          consecutiveFailures: s.consecutive_failures,
          presentInDoc: s.present_in_doc === 1,
          hasHeaders: Boolean(s.headers_json),
          playableVerifiedAt: s.playable_verified_at
        }))
      };
    });

    return { items, total, page: safePage, pageSize: safeSize };
  }

  /**
   * Rich analytics for the smart dashboard: quality/codec/protocol distributions,
   * top failure causes, genre counts, and grace/orphan health counts.
   */
  getAnalytics() {
    const qualities = this.db.prepare(`
      SELECT COALESCE(NULLIF(resolution, ''), 'Unknown') AS label, COUNT(*) AS count
      FROM sources
      WHERE is_active = 1
      GROUP BY label
      ORDER BY count DESC
    `).all();

    const videoCodecs = this.db.prepare(`
      SELECT COALESCE(NULLIF(video_codec, ''), 'unknown') AS label, COUNT(*) AS count
      FROM sources
      WHERE is_active = 1
      GROUP BY label
      ORDER BY count DESC
      LIMIT 10
    `).all();

    const protocols = this.db.prepare(`
      SELECT source_type AS label, COUNT(*) AS count
      FROM sources
      WHERE is_active = 1
      GROUP BY source_type
      ORDER BY count DESC
    `).all();

    const topErrors = this.db.prepare(`
      SELECT
        CASE
          WHEN last_error IS NULL OR last_error = '' THEN 'Unknown error'
          WHEN LENGTH(last_error) > 90 THEN SUBSTR(last_error, 1, 90) || '...'
          ELSE last_error
        END AS error,
        stage,
        COUNT(*) AS count
      FROM sources
      WHERE is_active = 0 AND source_type != 'iptv_playlist' AND present_in_doc = 1
      GROUP BY error, stage
      ORDER BY count DESC
      LIMIT 12
    `).all();

    const topLiveGenres = this.db.prepare(`
      SELECT c.group_name AS genre, COUNT(DISTINCT c.id) AS channels, COUNT(s.id) AS streams
      FROM channels c
      JOIN sources s ON s.channel_id = c.id AND s.is_active = 1
      GROUP BY c.group_name
      ORDER BY channels DESC, c.group_name COLLATE NOCASE ASC
      LIMIT 20
    `).all();

    const healthFlags = this.db.prepare(`
      SELECT
        SUM(CASE WHEN is_active = 1 AND (consecutive_failures > 0 OR present_in_doc = 0) THEN 1 ELSE 0 END) AS grace_active,
        SUM(CASE WHEN is_active = 0 AND present_in_doc = 0 THEN 1 ELSE 0 END) AS prunable_inactive,
        SUM(CASE WHEN is_active = 0 AND stage = 'valid_media' AND present_in_doc = 1 THEN 1 ELSE 0 END) AS valid_media_failed_stage4,
        ROUND(AVG(CASE WHEN is_active = 1 AND latency_ms IS NOT NULL THEN latency_ms END), 1) AS avg_active_latency_ms
      FROM sources
    `).get();

    return {
      qualities,
      videoCodecs,
      protocols,
      topErrors,
      topLiveGenres,
      healthFlags: {
        graceActive: healthFlags?.grace_active || 0,
        prunableInactive: healthFlags?.prunable_inactive || 0,
        validMediaFailedStage4: healthFlags?.valid_media_failed_stage4 || 0,
        avgActiveLatencyMs: healthFlags?.avg_active_latency_ms ?? null
      }
    };
  }

  /**
   * Persists a single on-demand live probe result from the dashboard Probe Lab.
   */
  applySingleProbeResult(sourceId, obs) {
    const nowIso = obs.checkedAt || new Date().toISOString();
    const minStage = this.config.minServeStage;
    const isPlaylist = obs.sourceType === 'iptv_playlist';
    const passes = !isPlaylist && meetsServeThreshold(obs.stage, minStage);

    return this.runInTransaction(() => {
      if (isPlaylist) {
        this.stmts.updateSourceAsPlaylist.run(
          obs.stage,
          obs.latencyMs ?? null,
          obs.error || null,
          nowIso,
          nowIso,
          sourceId
        );
      } else if (passes) {
        this.stmts.updateSourceOnPass.run(
          obs.stage,
          obs.sourceType || 'direct_media',
          obs.latencyMs ?? null,
          obs.resolution || null,
          obs.videoCodec || null,
          obs.audioCodec || null,
          nowIso,
          obs.stage,
          nowIso,
          nowIso,
          sourceId
        );
      } else {
        this.stmts.updateSourceOnFail.run(
          obs.stage,
          obs.sourceType || 'unknown',
          obs.sourceType || 'unknown',
          0,
          obs.latencyMs ?? null,
          1,
          obs.error || null,
          nowIso,
          nowIso,
          sourceId
        );
      }
      return this.stmts.getSourceById.get(sourceId);
    });
  }

  setSourceActive(sourceId, isActive) {
    const existing = this.stmts.getSourceById.get(sourceId);
    if (!existing) return null;
    const nowIso = new Date().toISOString();
    const next = isActive ? 1 : 0;
    this.db.prepare(`
      UPDATE sources
      SET is_active = ?,
          consecutive_failures = CASE WHEN ? = 1 THEN 0 ELSE consecutive_failures END,
          updated_at = ?
      WHERE id = ?
    `).run(next, next, nowIso, sourceId);
    return this.stmts.getSourceById.get(sourceId);
  }

  pruneInactiveMissingSources() {
    return this.runInTransaction(() => {
      const deletedSources = this.db.prepare(`
        DELETE FROM sources
        WHERE present_in_doc = 0 AND is_active = 0
      `).run().changes;

      const deletedChannels = this.db.prepare(`
        DELETE FROM channels
        WHERE NOT EXISTS (SELECT 1 FROM sources s WHERE s.channel_id = channels.id)
      `).run().changes;

      return { deletedSources, deletedChannels };
    });
  }

  getActiveSourcesForExport({ genre = null } = {}) {
    const videoClause = this._activeVideoClause('s');
    const channelClause = this._activeChannelClause('c', { respectHiddenGroups: true });
    const where = [`s.is_active = 1`, `s.source_type != 'iptv_playlist'`];
    const params = [];
    if (genre) {
      where.push(`c.group_name = ?`);
      params.push(genre);
    }
    return this.db.prepare(`
      SELECT s.id, s.channel_id, s.url, s.raw_name, s.raw_group,
             s.raw_tvg_id, s.raw_tvg_name, s.raw_logo, s.headers_json,
             s.latency_ms, s.resolution, s.video_codec, s.audio_codec, s.source_type,
             s.consecutive_failures,
             c.display_name, c.group_name, c.logo_url
      FROM sources s
      JOIN channels c ON c.id = s.channel_id
      WHERE ${where.join(' AND ')}${videoClause}${channelClause}
      ORDER BY c.group_name COLLATE NOCASE ASC, c.display_name COLLATE NOCASE ASC, s.id ASC
    `).all(...params);
  }

  // ---- Runtime QoS Playback Telemetry (Tuliprox-style) ----

  recordPlaybackEvent(sourceId, { ok = true, failedOver = false, bytes = 0, error = null } = {}) {
    const sid = Number(sourceId);
    if (!Number.isInteger(sid) || sid <= 0) return;
    const nowIso = new Date().toISOString();
    try {
      this.db.prepare(`
        INSERT INTO source_qos (
          source_id, play_attempts, play_successes, play_failures, failover_events,
          total_bytes, last_played_at, last_error, updated_at
        ) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(source_id) DO UPDATE SET
          play_attempts = play_attempts + 1,
          play_successes = play_successes + excluded.play_successes,
          play_failures = play_failures + excluded.play_failures,
          failover_events = failover_events + excluded.failover_events,
          total_bytes = total_bytes + excluded.total_bytes,
          last_played_at = excluded.last_played_at,
          last_error = CASE WHEN excluded.last_error IS NOT NULL THEN excluded.last_error ELSE last_error END,
          updated_at = excluded.updated_at
      `).run(
        sid,
        ok ? 1 : 0,
        ok ? 0 : 1,
        failedOver ? 1 : 0,
        Math.max(0, Math.floor(Number(bytes) || 0)),
        nowIso,
        error ? String(error).slice(0, 240) : null,
        nowIso
      );
    } catch {
      // Ignore if source was pruned concurrently
    }
  }

  getQosLeaderboard(limit = 30) {
    return this.db.prepare(`
      SELECT q.*, s.raw_name, s.url, s.resolution, s.channel_id, c.display_name
      FROM source_qos q
      JOIN sources s ON s.id = q.source_id
      LEFT JOIN channels c ON c.id = s.channel_id
      ORDER BY q.play_attempts DESC, q.play_successes DESC
      LIMIT ?
    `).all(Math.max(1, Math.min(200, limit)));
  }

  // ---- Provider Maintenance / Mute Mode (Tuliprox-style) ----

  getMutedHostSet() {
    const rows = this.db.prepare(`SELECT hostname FROM provider_maintenance`).all();
    return new Set(rows.map((r) => String(r.hostname).toLowerCase()));
  }

  listMutedHosts() {
    return this.db.prepare(`SELECT hostname, reason, muted_at FROM provider_maintenance ORDER BY muted_at DESC`).all();
  }

  setHostMuted(hostname, muted, reason = '') {
    const clean = String(hostname || '').trim().toLowerCase();
    if (!clean) return null;
    if (muted) {
      const nowIso = new Date().toISOString();
      this.db.prepare(`
        INSERT INTO provider_maintenance (hostname, reason, muted_at)
        VALUES (?, ?, ?)
        ON CONFLICT(hostname) DO UPDATE SET reason = excluded.reason, muted_at = excluded.muted_at
      `).run(clean, String(reason || '').slice(0, 200), nowIso);
      return { hostname: clean, muted: true, reason: String(reason || '').slice(0, 200), muted_at: nowIso };
    }
    this.db.prepare(`DELETE FROM provider_maintenance WHERE hostname = ?`).run(clean);
    return { hostname: clean, muted: false };
  }

  // ---- XMLTV EPG Sources & Programs (Dispatcharr-style) ----

  listXmltvSources() {
    return this.db.prepare(`
      SELECT id, name, url, enabled, last_fetched_at, last_program_count, last_error, created_at
      FROM xmltv_sources
      ORDER BY id ASC
    `).all();
  }

  addXmltvSource({ name, url }) {
    const nowIso = new Date().toISOString();
    const res = this.db.prepare(`
      INSERT INTO xmltv_sources (name, url, enabled, created_at)
      VALUES (?, ?, 1, ?)
    `).run(String(name || 'XMLTV Feed').trim().slice(0, 120), String(url).trim(), nowIso);
    return this.db.prepare(`SELECT * FROM xmltv_sources WHERE id = ?`).get(Number(res.lastInsertRowid));
  }

  deleteXmltvSource(id) {
    const res = this.db.prepare(`DELETE FROM xmltv_sources WHERE id = ?`).run(Number(id));
    return res.changes > 0;
  }

  updateXmltvSource(id, { enabled, name } = {}) {
    const existing = this.db.prepare(`SELECT * FROM xmltv_sources WHERE id = ?`).get(Number(id));
    if (!existing) return null;
    const nextEnabled = enabled !== undefined ? (enabled ? 1 : 0) : existing.enabled;
    const nextName =
      name !== undefined && String(name).trim()
        ? String(name).trim().slice(0, 120)
        : existing.name;
    this.db
      .prepare(`UPDATE xmltv_sources SET enabled = ?, name = ? WHERE id = ?`)
      .run(nextEnabled, nextName, Number(id));
    return this.db.prepare(`SELECT * FROM xmltv_sources WHERE id = ?`).get(Number(id));
  }

  updateChannelMetadata(channelId, { name, group, logo, epgTvgId, country, language, category } = {}) {
    const existing = this.db.prepare(`SELECT * FROM channels WHERE id = ?`).get(channelId);
    if (!existing) return null;
    const nowIso = new Date().toISOString();
    const nextName =
      name !== undefined && String(name).trim()
        ? String(name).trim().slice(0, 160)
        : existing.display_name;
    const nextGroup =
      group !== undefined && String(group).trim()
        ? String(group).trim().slice(0, 100)
        : existing.group_name;
    const nextLogo =
      logo !== undefined ? (String(logo || '').trim().slice(0, 500) || null) : existing.logo_url;
    const nextEpgTvgId =
      epgTvgId !== undefined
        ? (String(epgTvgId || '').trim().slice(0, 160) || null)
        : existing.epg_tvg_id;
    const reclassified = classifyLiveChannel({
      name: nextName,
      group: nextGroup,
      tvgId: nextEpgTvgId
    });
    const nextCountry =
      country !== undefined
        ? (String(country || '').trim().toUpperCase().slice(0, 4) || null)
        : (existing.country || reclassified.country);
    const nextLanguage =
      language !== undefined
        ? (String(language || '').trim().slice(0, 40) || null)
        : (existing.language || reclassified.language);
    const nextCategory =
      category !== undefined && String(category).trim()
        ? String(category).trim().slice(0, 40)
        : (existing.category && existing.category !== 'General' ? existing.category : reclassified.category);
    this.db
      .prepare(`
        UPDATE channels
        SET display_name = ?, group_name = ?, logo_url = ?, epg_tvg_id = ?,
            country = ?, language = ?, category = ?, user_edited = 1, updated_at = ?
        WHERE id = ?
      `)
      .run(nextName, nextGroup, nextLogo, nextEpgTvgId, nextCountry, nextLanguage, nextCategory, nowIso, channelId);
    return this.db.prepare(`SELECT * FROM channels WHERE id = ?`).get(channelId);
  }

  replaceXmltvPrograms(sourceId, programs, { error = null } = {}) {
    const nowIso = new Date().toISOString();
    return this.runInTransaction(() => {
      if (error) {
        this.db.prepare(`
          UPDATE xmltv_sources SET last_fetched_at = ?, last_error = ? WHERE id = ?
        `).run(nowIso, String(error).slice(0, 300), Number(sourceId));
        return 0;
      }
      this.db.prepare(`DELETE FROM epg_programs WHERE source_id = ?`).run(Number(sourceId));
      const ins = this.db.prepare(`
        INSERT INTO epg_programs (source_id, channel_key, channel_name, title, description, category, start_ms, end_ms)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const p of programs) {
        ins.run(
          Number(sourceId),
          p.channelKey,
          p.channelName,
          p.title,
          p.description || null,
          p.category || null,
          p.startMs,
          p.endMs
        );
      }
      this.db.prepare(`
        UPDATE xmltv_sources
        SET last_fetched_at = ?, last_program_count = ?, last_error = NULL
        WHERE id = ?
      `).run(nowIso, programs.length, Number(sourceId));
      return programs.length;
    });
  }

  queryEpgForKeys(keys, { fromMs = Date.now() - 3600000, toMs = Date.now() + 8 * 3600000, limit = 10000 } = {}) {
    const cleanKeys = [...new Set((keys || []).map((k) => String(k || '').trim().toLowerCase()).filter(Boolean))];
    if (cleanKeys.length === 0) return [];
    const results = [];
    const chunkSize = 400;
    for (let i = 0; i < cleanKeys.length; i += chunkSize) {
      const chunk = cleanKeys.slice(i, i + chunkSize);
      const placeholders = chunk.map(() => '?').join(',');
      const remaining = Math.max(1, limit - results.length);
      const rows = this.db.prepare(`
        SELECT channel_key, channel_name, title, description, category, start_ms, end_ms
        FROM epg_programs
        WHERE channel_key IN (${placeholders}) AND end_ms >= ? AND start_ms <= ?
        ORDER BY start_ms ASC
        LIMIT ?
      `).all(...chunk, fromMs, toMs, remaining);
      results.push(...rows);
      if (results.length >= limit) break;
    }
    return results;
  }

  listActiveChannelsForEpg() {
    const videoClause = this._activeVideoClause('s');
    const channelClause = this._activeChannelClause('c', { respectHiddenGroups: true });
    const rows = this.db.prepare(`
      SELECT c.id AS channel_id, c.display_name, c.group_name, c.logo_url, c.epg_tvg_id,
             s.id AS source_id, s.raw_name, s.raw_tvg_id, s.resolution, s.latency_ms
      FROM channels c
      JOIN sources s ON s.channel_id = c.id AND s.is_active = 1${videoClause}
      WHERE 1 = 1${channelClause}
      ORDER BY c.id ASC, COALESCE(s.latency_ms, 999999) ASC, s.id ASC
    `).all();

    const byChannel = new Map();
    for (const r of rows) {
      let entry = byChannel.get(r.channel_id);
      if (!entry) {
        entry = {
          id: r.channel_id,
          name: r.display_name,
          group: r.group_name || 'General',
          logo: r.logo_url || null,
          epgTvgId: r.epg_tvg_id || null,
          bestSourceId: r.source_id,
          bestResolution: r.resolution || null,
          rawTvgIds: [],
          rawNames: []
        };
        byChannel.set(r.channel_id, entry);
      }
      if (r.raw_tvg_id) entry.rawTvgIds.push(r.raw_tvg_id);
      if (r.raw_name) entry.rawNames.push(r.raw_name);
    }
    return [...byChannel.values()];
  }

  queryGuideWindow({ fromMs = Date.now() - 1800000, toMs = Date.now() + 6 * 3600000, limit = 5000 } = {}) {
    return this.db.prepare(`
      SELECT channel_key, channel_name, title, description, category, start_ms, end_ms
      FROM epg_programs
      WHERE end_ms >= ? AND start_ms <= ?
      ORDER BY channel_key ASC, start_ms ASC
      LIMIT ?
    `).all(fromMs, toMs, limit);
  }

  searchEpgPrograms(query, { fromMs = Date.now(), toMs = Date.now() + 24 * 3600000, limit = 60, allowedKeys = null } = {}) {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return [];
    const p = `%${escapeLikePattern(q)}%`;
    const safeLimit = Math.max(1, Math.min(200, limit));
    if (Array.isArray(allowedKeys) && allowedKeys.length > 0) {
      const results = [];
      const chunkSize = 400;
      for (let i = 0; i < allowedKeys.length; i += chunkSize) {
        const chunk = allowedKeys.slice(i, i + chunkSize);
        const placeholders = chunk.map(() => '?').join(',');
        const rows = this.db.prepare(`
          SELECT channel_key, channel_name, title, description, category, start_ms, end_ms
          FROM epg_programs
          WHERE channel_key IN (${placeholders}) AND end_ms >= ? AND start_ms <= ?
            AND (
              LOWER(title) LIKE ? ESCAPE '\\'
              OR LOWER(COALESCE(description, '')) LIKE ? ESCAPE '\\'
              OR LOWER(COALESCE(category, '')) LIKE ? ESCAPE '\\'
              OR LOWER(COALESCE(channel_name, '')) LIKE ? ESCAPE '\\'
            )
          ORDER BY
            CASE WHEN start_ms <= ? AND end_ms > ? THEN 0 ELSE 1 END ASC,
            start_ms ASC
          LIMIT ?
        `).all(...chunk, fromMs, toMs, p, p, p, p, fromMs, fromMs, safeLimit);
        results.push(...rows);
      }
      results.sort((a, b) => {
        const aLive = a.start_ms <= fromMs && a.end_ms > fromMs ? 0 : 1;
        const bLive = b.start_ms <= fromMs && b.end_ms > fromMs ? 0 : 1;
        return aLive - bLive || a.start_ms - b.start_ms;
      });
      return results.slice(0, safeLimit);
    }
    return this.db.prepare(`
      SELECT channel_key, channel_name, title, description, category, start_ms, end_ms
      FROM epg_programs
      WHERE end_ms >= ? AND start_ms <= ?
        AND (
          LOWER(title) LIKE ? ESCAPE '\\'
          OR LOWER(COALESCE(description, '')) LIKE ? ESCAPE '\\'
          OR LOWER(COALESCE(category, '')) LIKE ? ESCAPE '\\'
          OR LOWER(COALESCE(channel_name, '')) LIKE ? ESCAPE '\\'
        )
      ORDER BY
        CASE WHEN start_ms <= ? AND end_ms > ? THEN 0 ELSE 1 END ASC,
        start_ms ASC
      LIMIT ?
    `).all(fromMs, toMs, p, p, p, p, fromMs, fromMs, safeLimit);
  }

  bulkUpdateChannels({ channelIds = [], action = '', group = null } = {}) {
    const ids = [...new Set((Array.isArray(channelIds) ? channelIds : []).map((x) => String(x || '').trim()).filter(Boolean))].slice(0, 200);
    if (ids.length === 0) return { updated: 0 };
    const nowIso = new Date().toISOString();
    return this.runInTransaction(() => {
      let updated = 0;
      if (action === 'favorite') {
        const ins = this.db.prepare(`INSERT OR IGNORE INTO favorite_channels (channel_id, pinned_at) VALUES (?, ?)`);
        for (const id of ids) {
          const info = ins.run(id, nowIso);
          updated += info.changes;
        }
      } else if (action === 'unfavorite') {
        const del = this.db.prepare(`DELETE FROM favorite_channels WHERE channel_id = ?`);
        for (const id of ids) {
          const info = del.run(id);
          updated += info.changes;
        }
      } else if (action === 'set_group') {
        const nextGroup = String(group || '').trim().slice(0, 100);
        if (!nextGroup) return { updated: 0 };
        const upd = this.db.prepare(`UPDATE channels SET group_name = ?, user_edited = 1, updated_at = ? WHERE id = ?`);
        for (const id of ids) {
          const info = upd.run(nextGroup, nowIso, id);
          updated += info.changes;
        }
      }
      return { updated };
    });
  }
}
