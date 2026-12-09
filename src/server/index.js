import express from 'express';
import { EpgService } from '../checker/epgService.js';
import { XmltvService } from '../checker/xmltvService.js';
import { createStremioRouter } from './stremioRoutes.js';
import {
  createRelayExecutor,
  createRelayTokenSigner,
  createStreamRelayRouter,
  loadOrCreateRelaySecret
} from './streamRelay.js';
import { createXtreamServerRouter } from './xtreamServerRoutes.js';
import { createHdhrRouter } from './hdhrRoutes.js';

export function createApp({ repo, config, scanner = null, dashboardRouter = null, vod = null, epg = null, xmltv = null }) {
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

  // Always initialize EpgService & shared XmltvService so toggling ENABLE_EPG at runtime works immediately
  const epgService = epg || new EpgService(config);
  const xmltvService = xmltv || new XmltvService({ repo, config });
  // Always initialize relay signer & executor so toggling ENABLE_STREAM_RELAY at runtime in Settings works immediately
  const relaySecret = loadOrCreateRelaySecret({
    adminToken: config.adminToken || null,
    dataDir: config.dataDir,
    ephemeral: config.dbPath === ':memory:'
  });
  const relaySigner = createRelayTokenSigner(relaySecret);
  const executeRelay = createRelayExecutor({ config, signer: relaySigner, repo });
  app.locals.executeRelay = executeRelay;

  // Mount Stremio protocol endpoints (route-scoped CORS *)
  app.use(createStremioRouter(repo, config, vod, { epg: epgService, xmltv: xmltvService, relaySigner }));

  // Mount HMAC-signed SSRF-safe stream relay (/play/:token — dynamically checks config.enableStreamRelay)
  app.use(createStreamRelayRouter({ repo, vod, config, signer: relaySigner, executeRelay }));

  // Mount localhost-guarded Xtream Codes API v2 server for IPTVnator / TiviMate / Kodi
  app.use(createXtreamServerRouter({ repo, vod, epg: epgService, xmltv: xmltvService, config, executeRelay }));

  // Mount HDHomeRun tuner emulation for Plex / Jellyfin / Emby Live TV & DVR
  app.use(createHdhrRouter({ repo, config, relaySigner }));

  // Mount localhost dashboard & protected control endpoints (no wildcard CORS)
  if (dashboardRouter) {
    app.use(dashboardRouter);
  }

  // Terminal error handler: never return a stack trace or internal paths to clients.
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    console.error('[http]', err);
    const status = Number.isInteger(err?.status) && err.status >= 400 && err.status < 500 ? err.status : 500;
    res.status(status).json({ error: status === 400 ? 'Invalid request' : 'Internal server error' });
  });

  return app;
}
