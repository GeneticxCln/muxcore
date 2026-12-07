import express from 'express';
import { createStremioRouter } from './stremioRoutes.js';

export function createApp({ repo, config, scanner = null, dashboardRouter = null, vod = null }) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '64kb' }));

  // Mount Stremio protocol endpoints (route-scoped CORS *)
  app.use(createStremioRouter(repo, config, vod));

  // Mount localhost dashboard & protected control endpoints (no wildcard CORS)
  if (dashboardRouter) {
    app.use(dashboardRouter);
  }

  return app;
}
