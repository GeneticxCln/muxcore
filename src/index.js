import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadConfig } from './config.js';
import { openDatabase, recoverInterruptedScans } from './db/database.js';
import { AddonRepository } from './db/repository.js';
import { VodStore } from './vod/vodStore.js';
import { EpgService } from './checker/epgService.js';
import { XmltvService } from './checker/xmltvService.js';
import { SourceScanner } from './checker/scanner.js';
import { killAllPlaybackChildren } from './checker/playbackStage.js';
import { stopAllThumbnailCaptures } from './checker/thumbnailService.js';
import { closePinnedAgent } from './security/ssrf.js';
import { createDashboardRouter } from './server/dashboardRoutes.js';
import { createApp } from './server/index.js';
import { regenerateDoc } from './docRegenerator.js';
import { generateWorkingDocsFromDb } from './docCleaner.js';
import { AutoUpdater } from './updater.js';
import { WebRemuxManager } from './server/webRemux.js';

export function startAddonServer(env = process.env) {
  const config = loadConfig(env);
  fs.mkdirSync(config.docDir, { recursive: true });

  const db = openDatabase(config.dbPath);
  const recovered = recoverInterruptedScans(db);
  if (recovered > 0) {
    console.warn(`[startup] Recovered ${recovered} interrupted scan(s) without modifying active sources.`);
  }

  const repo = new AddonRepository(db, config);
  const cleanedOnBoot = repo.cleanupNonLiveActiveSources();
  if (cleanedOnBoot > 0) {
    console.log(`[startup] Deactivated ${cleanedOnBoot} non-live source(s) (audio-only, promo dividers, or VOD files) from Live TV.`);
  }
  const vod = new VodStore({
    cachePath: config.vodCachePath,
    indexDbPath: config.vodIndexDbPath,
    includeLanguages: config.vodIncludeLanguages,
    excludeLanguages: config.vodExcludeLanguages
  }).load();
  if (vod.hasContent()) {
    const vodCounts = vod.counts();
    console.log(
      `[vod] Boot cache: ${vodCounts.movies} movies (${vodCounts.adultMovies} adult), ` +
      `${vodCounts.series} series (${vodCounts.adultSeries} adult), ${vodCounts.portals} portals`
    );
  }
  const vodWatcher = config.vodWatchCache
    ? vod.watch({
        onReload: (result) => {
          console.log(
            `[vod] Cache reloaded: ${result.counts.movies} movies, ` +
            `${result.counts.series} series, ${result.counts.portals} portals`
          );
        }
      })
    : null;
  if (vodWatcher) console.log('[vod] Watching cache for hot reload');
  const scanner = new SourceScanner(repo, config);
  let suppressRegenFile = null;
  let suppressWatchUntil = 0;

  scanner.onScanCommitted = async (summary) => {
    if (!summary.docSnapshotComplete) return { skipped: 'incomplete-doc-snapshot' };
    const out = {};

    if (config.autoGenerateWorkingDocs) {
      try {
        const workRes = generateWorkingDocsFromDb({ db, config });
        out.workingDocs = workRes.generated;
        for (const item of workRes.generated) {
          const verb = item.unchanged ? 'unchanged' : `wrote ${item.bytes} bytes`;
          console.log(
            `[working-doc] Scan #${summary.scanId}: ${item.sourceFile} -> ${item.relativeOutput} ` +
            `(${item.streams} working streams / ${item.channels} channels, ${verb})`
          );
        }
      } catch (err) {
        out.workingDocsError = err.message;
        console.warn(`[working-doc] ${err.message}`);
      }
    }

    if (!config.autoRegenerateDoc) return out;

    // The regenerated doc is written by us, not a user edit; suppress watcher events
    // only for the regenerated filename (and its temp sibling) across the write.
    const targetName = 'tv.txt';
    const suppressWindow = Math.max(5000, config.watchDebounceMs + 5000);
    suppressRegenFile = targetName;
    suppressWatchUntil = Date.now() + suppressWindow;
    const result = await regenerateDoc({ db, config });
    suppressWatchUntil = Date.now() + suppressWindow;
    const outcome = result.unchanged ? 'unchanged' : `wrote ${result.bytes} bytes`;
    console.log(
      `[doc-regen] Scan #${summary.scanId}: ${result.streamUrls} streams / ` +
      `${result.channels} channels -> ${result.output} (${outcome})`
    );
    return { ...result, ...out };
  };

  const logActivity = (msg, level = 'info') => {
    try { repo.appendActivity(msg, level); } catch { /* ignore */ }
  };
  const epg = new EpgService(config);
  const xmltv = new XmltvService({ repo, config, logActivity });
  const updater = new AutoUpdater({ config, logActivity });
  if (config.dbPath !== ':memory:') {
    updater.startScheduler();
    xmltv.startScheduler(12);
  }
  const webRemux = new WebRemuxManager({ config, logActivity });
  let intervalTimer = null;
  const rescheduleScanInterval = () => {
    if (intervalTimer) {
      clearInterval(intervalTimer);
      intervalTimer = null;
    }
    if (config.scanIntervalMinutes > 0) {
      intervalTimer = setInterval(() => {
        scanner.runScan({ trigger: 'scheduled', includeRecentlyDead: false }).catch((err) => {
          console.error('[scanner] Scheduled scan error:', err);
        });
      }, config.scanIntervalMinutes * 60 * 1000);
      intervalTimer.unref();
    }
  };
  const dashboardRouter = createDashboardRouter({
    repo,
    scanner,
    config,
    vod,
    epg,
    xmltv,
    updater,
    webRemux,
    rescheduleScanInterval
  });
  const app = createApp({ repo, config, scanner, dashboardRouter, vod, epg, xmltv });

  const server = http.createServer(app);
  let watcher = null;
  let watchTimer = null;

  server.listen(config.port, config.host, () => {
    const counts = repo.getSummaryCounts();
    console.log(`[stremio-addon] Listening on http://${config.host}:${config.port}`);
    console.log(`[stremio-addon] Manifest URL : http://${config.host}:${config.port}/manifest.json`);
    console.log(`[stremio-addon] Dashboard URL: http://${config.host}:${config.port}/`);
    console.log(
      `[stremio-addon] Boot cache   : ${counts.active_channels || 0} active channels (${counts.active_sources || 0} streams)`
    );

    // Kick off initial background scan without delaying server availability.
    // With SMART_STARTUP_SCAN=true, skip redundant full scans on restart if a recent
    // committed scan is fresh and no doc/ file changed since it finished.
    let skipBecauseFresh = false;
    if (!config.skipStartupScan && config.smartStartupScan) {
      const latest = repo.getLatestCommittedScan();
      if (latest?.finished_at && latest.doc_snapshot_complete) {
        const finishedMs = Date.parse(latest.finished_at);
        const freshnessMs = Math.max(15, config.scanIntervalMinutes || 60) * 60 * 1000;
        if (Number.isFinite(finishedMs) && Date.now() - finishedMs < freshnessMs) {
          let newestDocMs = 0;
          try {
            for (const entry of fs.readdirSync(config.docDir, { withFileTypes: true })) {
              if (!entry.isFile() || entry.name.startsWith('.')) continue;
              const m = fs.statSync(path.join(config.docDir, entry.name)).mtimeMs;
              if (m > newestDocMs) newestDocMs = m;
            }
          } catch {
            newestDocMs = Date.now();
          }
          if (newestDocMs <= finishedMs) {
            skipBecauseFresh = true;
            const ageMin = Math.max(0, Math.round((Date.now() - finishedMs) / 60000));
            console.log(
              `[scanner] Skipping startup scan — committed scan #${latest.id} is fresh (${ageMin}m old) and doc/ is unchanged.`
            );
          }
        }
      }
    }

    if (!config.skipStartupScan && !skipBecauseFresh) {
      scanner
        .runScan({ trigger: 'startup', includeRecentlyDead: false })
        .then((summary) => {
          const tested = summary.counts?.tested ?? 0;
          const playable = summary.counts?.playableCount ?? 0;
          const rejected = Math.max(0, tested - playable);
          console.log(
            `[scanner] Startup scan #${summary.scanId} COMPLETE (${summary.status}): ` +
            `${tested} links tested -> ${playable} playable, ${rejected} rejected ` +
            `(${summary.linksPerSec} links/s, el_p99=${summary.elDelayP99Ms}ms)`
          );
          console.log(
            `[stremio-addon] READY — install http://${config.host}:${config.port}/manifest.json in Stremio (leave this terminal running)`
          );
        })
        .catch((err) => {
          console.error('[scanner] Startup scan error:', err);
        });
    } else if (config.skipStartupScan) {
      console.log('[scanner] Startup scan skipped by SKIP_STARTUP_SCAN');
    }
  });

  // Watch doc/ directory with debounce
  if (config.watchDocDir) {
    try {
      watcher = fs.watch(config.docDir, { persistent: false }, (_eventType, filename) => {
        if (filename && filename.startsWith('.')) return;
        if (filename && (filename === 'working' || filename.startsWith('working/') || filename.startsWith('working\\'))) return;
        if (filename && /\.tmp-\d+$/i.test(filename)) return;
        if (
          Date.now() < suppressWatchUntil &&
          (!filename || (suppressRegenFile && (filename === suppressRegenFile || filename.startsWith(`${suppressRegenFile}.tmp-`))))
        ) {
          return;
        }
        clearTimeout(watchTimer);
        watchTimer = setTimeout(() => {
          console.log(`[watcher] Detected change in doc/${filename || '(directory)'}; triggering scan...`);
          scanner
            .runScan({ trigger: 'watcher', includeRecentlyDead: true })
            .then((summary) => {
              const tested = summary.counts?.tested ?? 0;
              const playable = summary.counts?.playableCount ?? 0;
              console.log(
                `[scanner] Watcher scan #${summary.scanId} COMPLETE (${summary.status}): ` +
                `${tested}/${tested} tested -> ${playable} playable`
              );
            })
            .catch((err) => {
              console.error('[scanner] Watcher scan error:', err);
            });
        }, config.watchDebounceMs);
      });
      watcher.on('error', (err) => {
        console.warn(`[watcher] Watcher error on ${config.docDir}: ${err.message}`);
      });
    } catch (err) {
      console.warn(`[watcher] Could not watch ${config.docDir}: ${err.message}`);
    }
  }

  // Periodic incremental re-validation (dynamically reschedulable from Settings Studio)
  rescheduleScanInterval();

  let shutdownPromise = null;
  const shutdown = (signal = 'shutdown', { exitProcess = false } = {}) => {
    if (shutdownPromise) return shutdownPromise;
    shutdownPromise = (async () => {
      console.log(`[shutdown] Received ${signal}, shutting down cleanly...`);
      clearTimeout(watchTimer);
      if (intervalTimer) clearInterval(intervalTimer);
      updater.stopScheduler();
      xmltv.stopScheduler();
      webRemux.stopAll({ sync: true });
      stopAllThumbnailCaptures();
      dashboardRouter.cleanup?.();
      process.off('SIGINT', onSigInt);
      process.off('SIGTERM', onSigTerm);
      if (watcher) watcher.close();
      if (vodWatcher) vodWatcher.close();
      scanner.abort?.();
      killAllPlaybackChildren();
      if (scanner.inFlightPromise) {
        let scanWaitTimer;
        try {
          await Promise.race([
            scanner.inFlightPromise.catch(() => {}),
            new Promise((resolve) => {
              scanWaitTimer = setTimeout(resolve, 3000);
              scanWaitTimer.unref?.();
            })
          ]);
        } finally {
          clearTimeout(scanWaitTimer);
        }
      }
      await closePinnedAgent().catch(() => {});
      await new Promise((resolve) => {
        const forceTimer = setTimeout(() => {
          server.closeAllConnections?.();
          resolve();
        }, 3000);
        forceTimer.unref();
        server.close(() => {
          clearTimeout(forceTimer);
          resolve();
        });
        server.closeIdleConnections?.();
      });
      try {
        vod.close?.();
      } catch {
        // Ignore VOD index close error
      }
      try {
        db.close();
      } catch {
        // Ignore already-closed database
      }
      if (exitProcess) process.exit(0);
    })();
    return shutdownPromise;
  };

  const onSigInt = () => shutdown('SIGINT', { exitProcess: true });
  const onSigTerm = () => shutdown('SIGTERM', { exitProcess: true });
  process.once('SIGINT', onSigInt);
  process.once('SIGTERM', onSigTerm);

  return { server, db, repo, scanner, vod, vodWatcher, config, shutdown };
}

// Run directly when executed via `node src/index.js`
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  startAddonServer();
}
