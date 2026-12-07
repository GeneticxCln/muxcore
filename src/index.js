import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadConfig } from './config.js';
import { openDatabase, recoverInterruptedScans } from './db/database.js';
import { AddonRepository } from './db/repository.js';
import { SourceScanner } from './checker/scanner.js';
import { killAllPlaybackChildren } from './checker/playbackStage.js';
import { closePinnedAgent } from './security/ssrf.js';
import { createDashboardRouter } from './server/dashboardRoutes.js';
import { createApp } from './server/index.js';

export function startAddonServer(env = process.env) {
  const config = loadConfig(env);
  fs.mkdirSync(config.docDir, { recursive: true });

  const db = openDatabase(config.dbPath);
  const recovered = recoverInterruptedScans(db);
  if (recovered > 0) {
    console.warn(`[startup] Recovered ${recovered} interrupted scan(s) without modifying active sources.`);
  }

  const repo = new AddonRepository(db, config);
  const scanner = new SourceScanner(repo, config);
  const dashboardRouter = createDashboardRouter({ repo, scanner, config });
  const app = createApp({ repo, config, scanner, dashboardRouter });

  const server = http.createServer(app);
  let watcher = null;
  let watchTimer = null;
  let intervalTimer = null;

  server.listen(config.port, config.host, () => {
    const counts = repo.getSummaryCounts();
    console.log(`[stremio-addon] Listening on http://${config.host}:${config.port}`);
    console.log(`[stremio-addon] Manifest URL : http://${config.host}:${config.port}/manifest.json`);
    console.log(`[stremio-addon] Dashboard URL: http://${config.host}:${config.port}/`);
    console.log(
      `[stremio-addon] Boot cache   : ${counts.active_channels || 0} active channels (${counts.active_sources || 0} streams)`
    );

    // Kick off initial background scan without delaying server availability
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
  });

  // Watch doc/ directory with debounce
  if (config.watchDocDir) {
    try {
      watcher = fs.watch(config.docDir, { persistent: false }, (_eventType, filename) => {
        if (filename && filename.startsWith('.')) return;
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
    } catch (err) {
      console.warn(`[watcher] Could not watch ${config.docDir}: ${err.message}`);
    }
  }

  // Periodic incremental re-validation
  if (config.scanIntervalMinutes > 0) {
    intervalTimer = setInterval(() => {
      scanner.runScan({ trigger: 'scheduled', includeRecentlyDead: false }).catch((err) => {
        console.error('[scanner] Scheduled scan error:', err);
      });
    }, config.scanIntervalMinutes * 60 * 1000);
    intervalTimer.unref();
  }

  const shutdown = async (signal) => {
    console.log(`[shutdown] Received ${signal}, shutting down cleanly...`);
    clearTimeout(watchTimer);
    if (intervalTimer) clearInterval(intervalTimer);
    if (watcher) watcher.close();
    killAllPlaybackChildren();
    await closePinnedAgent().catch(() => {});
    await new Promise((resolve) => server.close(resolve));
    db.close();
    process.exit(0);
  };

  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));

  return { server, db, repo, scanner, config, shutdown };
}

// Run directly when executed via `node src/index.js`
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  startAddonServer();
}
