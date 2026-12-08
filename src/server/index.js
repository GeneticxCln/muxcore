import express from 'express';
import { EpgService } from '../checker/epgService.js';
import { createStremioRouter } from './stremioRoutes.js';
import { createRelayTokenSigner, createStreamRelayRouter, loadOrCreateRelaySecret } from './streamRelay.js';

export function createApp({ repo, config, scanner = null, dashboardRouter = null, vod = null, epg = null }) {
  const app = express();
  app.disable('x-powered-by');
  const defaultJson = express.json({ limit: '64kb' });
  const uploadJson = express.json({ limit: '16mb' });
  app.use((req, res, next) => {
    if (req.path === '/api/doc/scan-to-working') {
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

  // Mount Stremio protocol endpoints (route-scoped CORS *)
  app.use(createStremioRouter(repo, config, vod, { epg: epgService, relaySigner }));

  // Mount opt-in HMAC-signed SSRF-safe stream relay (/play/:token)
  if (config.enableStreamRelay && relaySigner) {
    app.use(createStreamRelayRouter({ repo, vod, config, signer: relaySigner }));
  }

  // Mount localhost dashboard & protected control endpoints (no wildcard CORS)
  if (dashboardRouter) {
    app.use(dashboardRouter);
  }

  return app;
}
