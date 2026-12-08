import express from 'express';
import { EpgService } from '../checker/epgService.js';
import { createStremioRouter } from './stremioRoutes.js';
import {
  createRelayExecutor,
  createRelayTokenSigner,
  createStreamRelayRouter,
  loadOrCreateRelaySecret
} from './streamRelay.js';
import { createXtreamServerRouter } from './xtreamServerRoutes.js';
import { createHdhrRouter } from './hdhrRoutes.js';

export function createApp({ repo, config, scanner = null, dashboardRouter = null, vod = null, epg = null }) {
  const app = express();
  app.disable('x-powered-by');
  const defaultJson = express.json({ limit: '64kb' });
  const uploadJson = express.json({ limit: '16mb' });
  app.use((req, res, next) => {
    if (req.path === '/api/doc/scan-to-working' || req.path === '/api/doc/upload') {
      return uploadJson(req, res, next);
    }
    return defaultJson(req, res, next);
  });

  const epgService = epg || (config.enableEpg ? new EpgService(config) : null);
  const relaySecret = config.enableStreamRelay
    ? loadOrCreateRelaySecret({
        adminToken: config.adminToken || null,
        dataDir: config.dataDir,
        ephemeral: config.dbPath === ':memory:'
      })
    : null;
  const relaySigner = relaySecret ? createRelayTokenSigner(relaySecret) : null;
  const executeRelay = config.enableStreamRelay && relaySigner
    ? createRelayExecutor({ config, signer: relaySigner, repo })
    : null;
  app.locals.executeRelay = executeRelay;

  // Mount Stremio protocol endpoints (route-scoped CORS *)
  app.use(createStremioRouter(repo, config, vod, { epg: epgService, relaySigner }));

  // Mount opt-in HMAC-signed SSRF-safe stream relay (/play/:token)
  if (config.enableStreamRelay && relaySigner) {
    app.use(createStreamRelayRouter({ repo, vod, config, signer: relaySigner, executeRelay }));
  }

  // Mount localhost-guarded Xtream Codes API v2 server for IPTVnator / TiviMate / Kodi
  app.use(createXtreamServerRouter({ repo, vod, epg: epgService, config, executeRelay }));

  // Mount HDHomeRun tuner emulation for Plex / Jellyfin / Emby Live TV & DVR
  app.use(createHdhrRouter({ repo, config, relaySigner }));

  // Mount localhost dashboard & protected control endpoints (no wildcard CORS)
  if (dashboardRouter) {
    app.use(dashboardRouter);
  }

  return app;
}
