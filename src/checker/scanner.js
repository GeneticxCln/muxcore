import { monitorEventLoopDelay } from 'node:perf_hooks';
import { loadDocDirectory } from '../parsers/index.js';
import { parseIptvM3u } from '../parsers/m3uParser.js';
import { groupParsedEntries } from '../grouping/channelGrouper.js';
import { HostLimiter } from './hostLimiter.js';
import { probeHttpStages } from './httpStages.js';
import { verifyStage4Playable } from './playbackStage.js';
import { fetchXtreamLiveEntries, isXtreamApiSourceUrl } from './xtreamApi.js';
import { buildXtreamHlsSiblingUrl } from './epgService.js';
import { safeHttpRequest } from '../security/ssrf.js';
import { readBoundedBody } from './httpStages.js';

function yieldEventLoop() {
  return new Promise((resolve) => setImmediate(resolve));
}

function getHostnameSafe(urlStr) {
  try {
    return new URL(urlStr).hostname.toLowerCase();
  } catch {
    return 'invalid';
  }
}

function getHostSafe(urlStr) {
  try {
    return new URL(urlStr).host.toLowerCase();
  } catch {
    return 'invalid';
  }
}

function isLikelyIptvPlaylistUrl(urlStr) {
  try {
    const u = new URL(urlStr);
    const p = u.pathname.toLowerCase();
    if (p.endsWith('.m3u')) return true;
    if (p.includes('get.php') || p.includes('player_api.php')) return true;
    // .m3u8 is excluded here because it is commonly an HLS media playlist.
    return (u.searchParams.get('type') || '').toLowerCase().includes('m3u');
  } catch {
    return false;
  }
}

/**
 * Bounds per-playlist parsing to roughly twice the fair share. This keeps
 * memory proportional to the global budget instead of the full playlist set.
 */
export function computeAdaptiveParseLimit({ maxChannels, estimatedPlaylists }) {
  const cap = Math.max(1, Number(maxChannels) || 1);
  const estimate = Math.max(1, Number(estimatedPlaylists) || 1);
  return Math.min(cap, Math.max(1, Math.ceil(cap / estimate) * 2));
}

function parseStoredHeaders(headersJson) {
  if (!headersJson) return null;
  try {
    const parsed = JSON.parse(headersJson);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Two-phase verification scanner with:
 *   - Batched SQLite writes + event-loop yields (DatabaseSync discipline)
 *   - Split HTTP (Stages 1-3) and Playback (Stage 4) worker pools
 *   - Bounded remote IPTV M3U expansion with depth/size/channel/time caps
 *   - Idempotent end-of-scan evaluation & circuit breaker
 *   - Throughput & event-loop p99 delay telemetry
 */
export class SourceScanner {
  constructor(repo, config, ssrfOptions = {}) {
    this.repo = repo;
    this.config = config;
    this.ssrfOptions = ssrfOptions;
    this.hostLimiter = new HostLimiter(config);
    this.onScanCommitted = null;

    this.inFlightPromise = null;
    this._aborted = false;
    this._paused = false;
    this._pausedAtMs = null;
    this._pausedTotalMs = 0;
    this._pauseWaiters = [];
    this.liveProgress = {
      running: false,
      paused: false,
      scanId: null,
      phase: 'idle',
      totalQueued: 0,
      httpCompleted: 0,
      playbackQueued: 0,
      playbackCompleted: 0,
      playableFound: 0,
      deadFound: 0,
      startedAt: null,
      lastResult: null
    };
  }

  _effectivePausedMs() {
    return this._pausedTotalMs + (this._paused && this._pausedAtMs ? Math.max(0, Date.now() - this._pausedAtMs) : 0);
  }

  getLiveProgress() {
    const p = this.liveProgress;
    const rawElapsedMs = p.startedAt ? Math.max(0, Date.now() - Date.parse(p.startedAt)) : 0;
    const elapsedSec = p.startedAt ? Math.max(0.5, (rawElapsedMs - this._effectivePausedMs()) / 1000) : 0;
    const tested = p.httpCompleted || 0;
    const total = p.totalQueued || 0;
    const playable = p.playableFound || 0;
    const dead = p.deadFound || 0;
    const linksPerSec = p.running && !this._paused && elapsedSec > 0 ? Number((tested / elapsedSec).toFixed(1)) : 0;
    const remaining = Math.max(0, total - tested);
    const etaSec =
      p.running && !this._paused && tested >= 3 && remaining > 0 && linksPerSec > 0
        ? Math.max(1, Math.round(remaining / linksPerSec))
        : null;
    return {
      ...p,
      paused: Boolean(this._paused && p.running),
      tested,
      total,
      playable,
      dead,
      linksPerSec,
      etaSec
    };
  }

  _wakePauseWaiters() {
    const waiters = this._pauseWaiters.splice(0, this._pauseWaiters.length);
    for (const resolve of waiters) resolve();
  }

  async _waitWhilePaused() {
    while (this._paused && !this._aborted) {
      await new Promise((resolve) => this._pauseWaiters.push(resolve));
    }
  }

  pause() {
    if (!this.liveProgress.running || this._paused) return false;
    this._paused = true;
    this._pausedAtMs = Date.now();
    this.liveProgress.paused = true;
    return true;
  }

  resume() {
    if (!this._paused) return false;
    if (this._pausedAtMs) {
      this._pausedTotalMs += Math.max(0, Date.now() - this._pausedAtMs);
      this._pausedAtMs = null;
    }
    this._paused = false;
    this.liveProgress.paused = false;
    this._wakePauseWaiters();
    return true;
  }

  abort() {
    this._aborted = true;
    if (this._pausedAtMs) {
      this._pausedTotalMs += Math.max(0, Date.now() - this._pausedAtMs);
      this._pausedAtMs = null;
    }
    this._paused = false;
    this.liveProgress.paused = false;
    this._wakePauseWaiters();
  }

  async runScan({ trigger = 'manual', includeRecentlyDead = undefined, onlyNew = false } = {}) {
    if (this.inFlightPromise) {
      return this.inFlightPromise;
    }

    this._aborted = false;
    this._paused = false;
    this._pausedAtMs = null;
    this._pausedTotalMs = 0;
    this.inFlightPromise = this._executeScan({ trigger, includeRecentlyDead, onlyNew })
      .finally(() => {
        this._paused = false;
        this._pausedAtMs = null;
        this._wakePauseWaiters();
        this.inFlightPromise = null;
      });

    return this.inFlightPromise;
  }

  async _upsertInBatches(groupedEntries) {
    const batchSize = this.config.dbBatchSize;
    const savedAll = [];
    for (let i = 0; i < groupedEntries.length; i += batchSize) {
      const slice = groupedEntries.slice(i, i + batchSize);
      const saved = this.repo.upsertChannelsAndSourcesBatch(slice);
      savedAll.push(...saved);
      if (i + batchSize < groupedEntries.length) {
        await yieldEventLoop();
      }
    }
    return savedAll;
  }

  async _executeScan({ trigger, includeRecentlyDead, onlyNew = false }) {
    const startedMs = Date.now();
    const startedIso = new Date(startedMs).toISOString();
    const elMonitor = monitorEventLoopDelay({ resolution: 10 });
    elMonitor.enable();

    this.liveProgress = {
      running: true,
      scanId: null,
      phase: 'parsing_doc',
      totalQueued: 0,
      httpCompleted: 0,
      playbackQueued: 0,
      playbackCompleted: 0,
      playableFound: 0,
      deadFound: 0,
      startedAt: startedIso,
      lastResult: this.liveProgress.lastResult
    };

    let scanId = null;

    try {
      // 1. Parse doc/ directory
      const docResult = await loadDocDirectory(this.config.docDir);
      const groupedLocal = groupParsedEntries(docResult.entries, {
        groupingMode: this.config.groupingMode,
        idPrefix: this.config.idPrefix
      }).map((e) => ({ ...e, originType: 'local_doc', parentSourceId: null }));

      const savedLocal = await this._upsertInBatches(groupedLocal);
      const seenLocalSourceIds = savedLocal.map((s) => s.sourceId);

      // Build queue of sources to test (respect explicit includeRecentlyDead: false for Smart Scan)
      const effectiveIncludeRecentlyDead =
        includeRecentlyDead !== undefined
          ? Boolean(includeRecentlyDead)
          : trigger === 'manual' || trigger === 'watcher';
      const candidates = this.repo.getSourcesForScan({
        includeRecentlyDead: effectiveIncludeRecentlyDead,
        onlyNew: Boolean(onlyNew),
        deadRecheckHours: this.config.deadRecheckHours,
        nowIso: startedIso
      });
      const recentlyDeadByUrl = effectiveIncludeRecentlyDead
        ? new Map()
        : this.repo.getRecentlyDeadUrls({
            deadRecheckHours: this.config.deadRecheckHours,
            nowIso: startedIso
          });

      const knownPlaylistCount = candidates.filter((s) => s.source_type === 'iptv_playlist').length;
      const likelyPlaylistCount = candidates.filter((s) => isLikelyIptvPlaylistUrl(s.url)).length;
      const adaptiveParseLimit = computeAdaptiveParseLimit({
        maxChannels: this.config.remoteM3uMaxChannels,
        estimatedPlaylists: Math.max(1, knownPlaylistCount, likelyPlaylistCount)
      });

      scanId = this.repo.createScan({
        trigger,
        totalUrls: candidates.length,
        httpConcurrency: this.config.httpConcurrency,
        playbackConcurrency: this.config.playbackConcurrency,
        startedAt: startedIso
      });

      this.liveProgress.scanId = scanId;
      this.liveProgress.phase = 'verifying';
      this.liveProgress.totalQueued = candidates.length;

      // Queues & state for two-tier verification + bounded remote M3U expansion
      const httpQueue = candidates.map((s) => ({
        id: s.id,
        url: s.url,
        headers: parseStoredHeaders(s.headers_json),
        depth: s.depth ?? (s.origin_type === 'remote_m3u' ? 1 : 0),
        parentSourceId: s.parent_source_id ?? null
      }));
      const visitedUrls = new Set(httpQueue.map((item) => item.url));
      // Playlists are collected during the probe phase, then expanded round-robin once
      // the full playlist set for this round is known.
      const pendingPlaylists = [];
      const sourceIdByUrl = new Map(candidates.map((s) => [s.url, s.id]));
      // Keep recently-dead children out of Tier 1b re-expansion while still accounting
      // for them as present children of their parent playlist.
      for (const [deadUrl, deadId] of recentlyDeadByUrl.entries()) {
        visitedUrls.add(deadUrl);
        sourceIdByUrl.set(deadUrl, deadId);
      }
      const getPlaylistCeiling = () => {
        const configured = this.config.remoteM3uMaxChannelsPerPlaylist;
        return configured > 0
          ? Math.min(configured, this.config.remoteM3uMaxChannels)
          : this.config.remoteM3uMaxChannels;
      };

      const playbackQueue = [];
      const pendingDbBatch = [];
      const completedRemoteParentMap = new Map(); // parentSourceId -> Set(childSourceIds)
      let remoteExpansionComplete = true;
      let totalRemoteChannelsExtracted = 0;

      // Diagnostics for the latest expansion: how many distinct child URLs were
      // actually seen versus how many the configured budget allowed us to keep.
      const expansionSeenUrls = new Set();
      const expansionDiagnostics = {
        enabled: this.config.expandRemoteM3u,
        budget: this.config.remoteM3uMaxChannels,
        perPlaylistParseLimit: adaptiveParseLimit,
        playlistsDiscovered: 0,
        uniqueEntriesDiscovered: 0,
        entriesSelected: 0,
        entriesExtracted: 0,
        notSelected: 0,
        cappedPlaylists: 0,
        truncatedPlaylists: 0,
        depthLimitedPlaylists: 0,
        limitedPlaylistCount: 0,
        limitedPlaylists: [],
        budgetExhausted: false,
        timeLimitReached: false,
        complete: null
      };
      const registerExpansionPlaylist = ({ item, entries, seenEntries, truncated, exceededPerPlaylistCap, reportedEntries }) => {
        expansionDiagnostics.playlistsDiscovered += 1;
        if (truncated) expansionDiagnostics.truncatedPlaylists += 1;
        if (exceededPerPlaylistCap) expansionDiagnostics.cappedPlaylists += 1;
        const seen = seenEntries || entries;
        for (const entry of seen) expansionSeenUrls.add(entry.url);
        if (truncated || exceededPerPlaylistCap) {
          expansionDiagnostics.limitedPlaylists.push({
            host: getHostSafe(item.url),
            entriesSeen: reportedEntries ?? seen.length,
            parseLimit: expansionDiagnostics.perPlaylistParseLimit,
            truncated: Boolean(truncated),
            parseCapped: Boolean(exceededPerPlaylistCap)
          });
        }
        pendingPlaylists.push({ item, entries, truncated, exceededPerPlaylistCap });
      };

      const flushObservations = async (force = false) => {
        if (pendingDbBatch.length === 0) return;
        if (!force && pendingDbBatch.length < this.config.dbBatchSize) return;
        const batch = pendingDbBatch.splice(0, pendingDbBatch.length);
        this.repo.recordScanResultsBatch(scanId, batch, { promotePassing: true });
        await yieldEventLoop();
      };

      const recordObservation = async (obs) => {
        pendingDbBatch.push(obs);
        if (obs.stage === 'playable') {
          this.liveProgress.playableFound += 1;
        } else if (obs.sourceType !== 'iptv_playlist' && obs.stage !== 'valid_media') {
          this.liveProgress.deadFound += 1;
        }
        await flushObservations(false);
      };

      // ---- Tier 1: HTTP Probe Pool (Stages 1-3 + Bounded Remote M3U Expansion) ----
      let httpCursor = 0;
      const runHttpWorker = async () => {
        while (!this._aborted) {
          await this._waitWhilePaused();
          if (this._aborted) break;
          const idx = httpCursor;
          if (idx >= httpQueue.length) break;
          httpCursor += 1;
          const item = httpQueue[idx];

          // Opt-in Xtream JSON API ingestion. The API is attempted before the
          // normal playlist probe; any failure falls back to the M3U path below.
          if (this.config.xtreamJsonApi && isXtreamApiSourceUrl(item.url)) {
            const parseLimit = Math.min(getPlaylistCeiling(), adaptiveParseLimit);
            try {
              const xtream = await fetchXtreamLiveEntries(
                item,
                this.config,
                this.hostLimiter,
                this.ssrfOptions,
                { maxEntries: parseLimit + 1 }
              );
              if (xtream.entries.length > 0) {
                this.liveProgress.httpCompleted += 1;
                const exceededPerPlaylistCap = xtream.total > parseLimit;
                await recordObservation({
                  sourceId: item.id,
                  stage: 'valid_playlist',
                  sourceType: 'iptv_playlist',
                  latencyMs: null,
                  error: xtream.truncated ? 'Xtream API response truncated at max byte limit' : null,
                  checkedAt: new Date().toISOString()
                });

                if (this.config.expandRemoteM3u) {
                  if (item.depth >= this.config.remoteM3uMaxDepth) {
                    remoteExpansionComplete = false;
                    expansionDiagnostics.depthLimitedPlaylists += 1;
                  } else {
                    if (exceededPerPlaylistCap || xtream.truncated) remoteExpansionComplete = false;
                    registerExpansionPlaylist({
                      item,
                      entries: xtream.entries.slice(0, parseLimit),
                      seenEntries: xtream.entries,
                      truncated: xtream.truncated,
                      exceededPerPlaylistCap,
                      reportedEntries: xtream.total
                    });
                  }
                }
                continue;
              }
            } catch {
              // The API is optional; fall through to the normal playlist probe.
            }
          }

          let probe;
          try {
            probe = await probeHttpStages(item, this.config, this.hostLimiter, this.ssrfOptions);
          } catch (err) {
            // One malformed source must never abort the whole scan.
            this.liveProgress.httpCompleted += 1;
            await recordObservation({
              sourceId: item.id,
              stage: 'dead',
              sourceType: 'unknown',
              latencyMs: null,
              error: `Probe error: ${err.message}`,
              checkedAt: new Date().toISOString()
            });
            continue;
          }
          this.liveProgress.httpCompleted += 1;

          // Handle remote IPTV M3U expansion with strict resource limits
          if (probe.sourceType === 'iptv_playlist') {
            await recordObservation({
              sourceId: item.id,
              stage: probe.stage,
              sourceType: 'iptv_playlist',
              latencyMs: probe.latencyMs,
              error: probe.truncated ? 'Remote playlist truncated at max byte limit' : null,
              checkedAt: new Date().toISOString()
            });

            if (this.config.expandRemoteM3u) {
              if (item.depth >= this.config.remoteM3uMaxDepth) {
                remoteExpansionComplete = false;
                expansionDiagnostics.depthLimitedPlaylists += 1;
              } else {
                // Parse now, but defer extraction so all discovered playlists can share
                // the global budget fairly. Read one extra entry to distinguish a playlist
                // that exactly fills its quota from one that has more. The adaptive parse
                // limit keeps large playlist sets from retaining every entry in memory.
                const parseLimit = Math.min(getPlaylistCeiling(), adaptiveParseLimit);
                const parsedEntries = parseIptvM3u(probe.playlistText || '', {
                  sourceFile: item.url,
                  maxEntries: parseLimit + 1
                });
                const exceededPerPlaylistCap = parsedEntries.length > parseLimit;
                if (probe.truncated || exceededPerPlaylistCap) {
                  remoteExpansionComplete = false;
                }
                registerExpansionPlaylist({
                  item,
                  entries: exceededPerPlaylistCap
                    ? parsedEntries.slice(0, parseLimit)
                    : parsedEntries,
                  seenEntries: parsedEntries,
                  truncated: probe.truncated,
                  exceededPerPlaylistCap
                });
              }
            }
            continue;
          }

          // If this source passed Stage 3 (valid_media), queue for Stage 4 playback decode
          if (probe.stage === 'valid_media' && probe.sampleTarget) {
            playbackQueue.push({ item, probe });
            this.liveProgress.playbackQueued += 1;
            continue;
          }

          // Stopped at dead / reachable / valid_playlist
          await recordObservation({
            sourceId: item.id,
            stage: probe.stage,
            sourceType: probe.sourceType,
            latencyMs: probe.latencyMs,
            error: probe.error || null,
            checkedAt: new Date().toISOString()
          });
        }
      };

      const runHttpPool = async () => {
        const remaining = httpQueue.length - httpCursor;
        if (remaining <= 0) return;
        const workers = Array.from(
          { length: Math.min(this.config.httpConcurrency, remaining) },
          () => runHttpWorker()
        );
        await Promise.all(workers);
      };

      await runHttpPool();

      // ---- Tier 1b: Round-robin remote M3U expansion ----
      // Every discovered playlist gets a turn before any playlist gets a second one.
      // Selected children are probed before the next round so nested playlists are included.
      const expansionStartedMs = Date.now();
      const expansionPausedBaseline = this._effectivePausedMs();
      const mutedHosts = this.repo.getMutedHostSet?.() || new Set();
      while (pendingPlaylists.length > 0 && !this._aborted) {
        await this._waitWhilePaused();
        if (this._aborted) break;
        const remainingCap = Math.max(0, this.config.remoteM3uMaxChannels - totalRemoteChannelsExtracted);
        if (remainingCap === 0) {
          remoteExpansionComplete = false;
          expansionDiagnostics.budgetExhausted = true;
          break;
        }
        const expansionActiveElapsedMs =
          Date.now() - expansionStartedMs - Math.max(0, this._effectivePausedMs() - expansionPausedBaseline);
        if (expansionActiveElapsedMs >= this.config.remoteM3uMaxTotalMs) {
          remoteExpansionComplete = false;
          expansionDiagnostics.timeLimitReached = true;
          break;
        }

        const playlists = pendingPlaylists.splice(0, pendingPlaylists.length);
        const perPlaylistLimit = getPlaylistCeiling();
        const selected = [];
        const selectedUrls = new Set();
        const positions = new Map(playlists.map((p) => [p.item.id, 0]));
        const takenCount = new Map();

        while (selected.length < remainingCap) {
          let progressed = false;
          for (const playlist of playlists) {
            if (selected.length >= remainingCap) break;
            if ((takenCount.get(playlist.item.id) || 0) >= perPlaylistLimit) continue;

            let pos = positions.get(playlist.item.id) || 0;
            let picked = false;
            while (pos < playlist.entries.length) {
              const entry = playlist.entries[pos];
              pos += 1;
              if (visitedUrls.has(entry.url) || selectedUrls.has(entry.url)) continue;
              if (mutedHosts.size > 0 && mutedHosts.has(getHostnameSafe(entry.url))) continue;
              selected.push({
                entry,
                parentId: playlist.item.id,
                parentDepth: playlist.item.depth
              });
              selectedUrls.add(entry.url);
              takenCount.set(playlist.item.id, (takenCount.get(playlist.item.id) || 0) + 1);
              picked = true;
              break;
            }
            positions.set(playlist.item.id, pos);
            if (picked) progressed = true;
          }
          if (!progressed) break;
        }

        expansionDiagnostics.entriesSelected += selected.length;

        const groupedChildren = groupParsedEntries(
          selected.map(({ entry }) => entry),
          { groupingMode: this.config.groupingMode, idPrefix: this.config.idPrefix }
        ).map((c, idx) => ({
          ...c,
          originType: 'remote_m3u',
          parentSourceId: selected[idx].parentId
        }));

        const savedChildren = await this._upsertInBatches(groupedChildren);
        totalRemoteChannelsExtracted += savedChildren.length;
        expansionDiagnostics.entriesExtracted = totalRemoteChannelsExtracted;

        const selectedIdByUrl = new Map();
        for (let i = 0; i < savedChildren.length; i += 1) {
          selectedIdByUrl.set(selected[i].entry.url, savedChildren[i].sourceId);
          sourceIdByUrl.set(selected[i].entry.url, savedChildren[i].sourceId);
        }

        // Register only fully-accounted playlists for absence/deactivation. A playlist
        // cut by budget, per-playlist quota, or truncation keeps its existing children present.
        for (const playlist of playlists) {
          const seen = new Set();
          let allAccounted = true;
          for (const entry of playlist.entries) {
            const id = selectedIdByUrl.get(entry.url) ?? sourceIdByUrl.get(entry.url);
            if (id == null) {
              allAccounted = false;
            } else {
              seen.add(id);
            }
          }
          if (!allAccounted || playlist.truncated || playlist.exceededPerPlaylistCap) {
            remoteExpansionComplete = false;
          } else {
            completedRemoteParentMap.set(playlist.item.id, seen);
          }
        }

        for (let i = 0; i < savedChildren.length; i += 1) {
          const sc = savedChildren[i];
          if (!visitedUrls.has(sc.url)) {
            visitedUrls.add(sc.url);
            httpQueue.push({
              id: sc.sourceId,
              url: sc.url,
              headers: selected[i].entry.headers || null,
              depth: selected[i].parentDepth + 1,
              parentSourceId: selected[i].parentId
            });
            this.liveProgress.totalQueued += 1;
          }
        }

        if (selected.length === 0) break;
        await runHttpPool();
      }

      expansionDiagnostics.uniqueEntriesDiscovered = expansionSeenUrls.size;
      expansionDiagnostics.entriesExtracted = totalRemoteChannelsExtracted;
      expansionDiagnostics.notSelected = Math.max(
        0,
        expansionDiagnostics.uniqueEntriesDiscovered - totalRemoteChannelsExtracted
      );
      expansionDiagnostics.complete = this.config.expandRemoteM3u ? remoteExpansionComplete : null;
      expansionDiagnostics.limitedPlaylistCount = expansionDiagnostics.limitedPlaylists.length;
      expansionDiagnostics.limitedPlaylists = expansionDiagnostics.limitedPlaylists
        .sort((a, b) => b.entriesSeen - a.entriesSeen || a.host.localeCompare(b.host))
        .slice(0, 50);

      // ---- Tier 2: Stage 4 Playback Verification Pool (ffprobe + bounded ffmpeg) ----
      this.liveProgress.phase = 'playback_verify';
      let pbCursor = 0;
      const runPlaybackWorker = async () => {
        while (!this._aborted) {
          await this._waitWhilePaused();
          if (this._aborted) break;
          const idx = pbCursor;
          if (idx >= playbackQueue.length) break;
          pbCursor += 1;
          const { item, probe } = playbackQueue[idx];
          const host = getHostnameSafe(probe.finalUrl || item.url);

          let pb;
          try {
            pb = await this.hostLimiter.withPlaybackSlot(host, () =>
              verifyStage4Playable(probe.sampleTarget, this.config, this.ssrfOptions)
            );
          } catch (err) {
            pb = { playable: false, error: `Stage 4 error: ${err.message}` };
          }
          this.liveProgress.playbackCompleted += 1;

          if (pb.playable) {
            // Verify Xtream HLS (.m3u8) sibling once per playable direct_media stream
            // so Stremio only prioritizes .m3u8 when the provider actually serves HLS.
            if (this.config.xtreamPreferHls && probe.sourceType === 'direct_media') {
              const hlsUrl = buildXtreamHlsSiblingUrl(item.url);
              if (hlsUrl) {
                let hlsOk = false;
                try {
                  const hlsRes = await safeHttpRequest(
                    hlsUrl,
                    {
                      headers: { 'user-agent': this.config.defaultUserAgent, ...(item.headers || {}) },
                      timeoutMs: 2500
                    },
                    {
                      allowPrivateHosts: this.config.allowPrivateHosts,
                      trustedPrivateCidrs: this.config.trustedPrivateCidrs,
                      maxRedirects: 2,
                      ...this.ssrfOptions
                    }
                  );
                  if (hlsRes.statusCode >= 200 && hlsRes.statusCode < 300) {
                    const body = await readBoundedBody(hlsRes.body, { maxBytes: 2048, timeoutMs: 2500 });
                    hlsOk = body.buffer.toString('utf8').includes('#EXTM3U');
                  } else {
                    hlsRes.body.on('error', () => {});
                    hlsRes.body.destroy();
                  }
                } catch {
                  hlsOk = false;
                }
                this.repo.setSourceHlsSiblingOk(item.id, hlsOk);
              }
            }
            await recordObservation({
              sourceId: item.id,
              stage: 'playable',
              sourceType: probe.sourceType,
              latencyMs: probe.latencyMs,
              resolution: pb.resolution,
              videoCodec: pb.videoCodec,
              audioCodec: pb.audioCodec,
              error: null,
              checkedAt: pb.verifiedAt
            });
          } else {
            // Reached Stage 3 (valid_media) but failed Stage 4 decode
            await recordObservation({
              sourceId: item.id,
              stage: 'valid_media',
              sourceType: probe.sourceType,
              latencyMs: probe.latencyMs,
              error: pb.error || 'Stage 4 playback verification failed',
              checkedAt: new Date().toISOString()
            });
          }
        }
      };

      if (playbackQueue.length > 0) {
        const pbWorkers = Array.from(
          { length: Math.min(this.config.playbackConcurrency, playbackQueue.length) },
          () => runPlaybackWorker()
        );
        await Promise.all(pbWorkers);
      }

      if (this._aborted) {
        elMonitor.disable();
        if (scanId !== null) {
          this.repo.failScan(scanId, 'Scan aborted during shutdown');
        }
        this.liveProgress.running = false;
        this.liveProgress.phase = 'idle';
        return { scanId, status: 'aborted' };
      }

      // Flush remaining staged observations + host telemetry
      await flushObservations(true);
      const hostStats = this.hostLimiter.drainStats();
      if (hostStats.length > 0) {
        this.repo.recordHostStatsBatch(hostStats);
      }

      // ---- Phase B: Logically Transactional End-of-Scan Evaluation ----
      this.liveProgress.phase = 'evaluating';
      elMonitor.disable();

      const elapsedSec = Math.max(0.001, (Date.now() - startedMs) / 1000);
      const linksPerSec = Number((this.liveProgress.httpCompleted / elapsedSec).toFixed(2));
      const elDelayP99Ms = Number((elMonitor.percentile(99) / 1e6).toFixed(2));

      const finalResult = this.repo.finalizeScan(scanId, {
        docSnapshotComplete: docResult.snapshotComplete,
        remoteExpansionComplete,
        seenLocalSourceIds,
        completedRemoteParentMap,
        expansionDiagnostics,
        totalUrls: this.liveProgress.totalQueued,
        linksPerSec,
        elDelayP99Ms,
        notes: docResult.fileErrors.length > 0
          ? `Doc parse errors: ${docResult.fileErrors.map((e) => `${e.file}: ${e.error}`).join('; ')}`
          : null
      });

      const summary = {
        scanId,
        ...finalResult,
        linksPerSec,
        elDelayP99Ms,
        docSnapshotComplete: docResult.snapshotComplete,
        remoteExpansionComplete,
        expansionDiagnostics
      };

      if (expansionDiagnostics.enabled && expansionDiagnostics.playlistsDiscovered > 0) {
        console.log(
          `[scanner] Expansion budget=${expansionDiagnostics.budget} ` +
          `seen=${expansionDiagnostics.uniqueEntriesDiscovered} ` +
          `extracted=${expansionDiagnostics.entriesExtracted} ` +
          `skipped=${expansionDiagnostics.notSelected} ` +
          `cappedPlaylists=${expansionDiagnostics.cappedPlaylists} ` +
          `truncatedPlaylists=${expansionDiagnostics.truncatedPlaylists} ` +
          `complete=${expansionDiagnostics.complete}`
        );
      }

      if (finalResult.status === 'committed' && typeof this.onScanCommitted === 'function') {
        try {
          summary.docRegeneration = await this.onScanCommitted(summary);
        } catch (err) {
          summary.docRegeneration = { error: err.message };
          console.warn(`[doc-regen] ${err.message}`);
        }
      }

      this.liveProgress.running = false;
      this.liveProgress.phase = 'idle';
      this.liveProgress.lastResult = summary;
      return summary;
    } catch (err) {
      elMonitor.disable();
      if (scanId !== null) {
        this.repo.failScan(scanId, `Unexpected scan error: ${err.message}`);
      }
      this.liveProgress.running = false;
      this.liveProgress.phase = 'failed';
      throw err;
    }
  }
}
