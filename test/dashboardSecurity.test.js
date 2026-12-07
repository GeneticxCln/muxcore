import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { loadConfig } from '../src/config.js';
import { openDatabase } from '../src/db/database.js';
import { AddonRepository } from '../src/db/repository.js';
import { createDashboardRouter } from '../src/server/dashboardRoutes.js';
import { createApp } from '../src/server/index.js';

describe('Dashboard route-scoped CORS & control endpoint security', () => {
  let db;
  let server;
  let baseUrl;
  let scanTriggeredCount = 0;

  before(async () => {
    const config = loadConfig({
      DB_PATH: ':memory:',
      ADMIN_TOKEN: 'super-secret-token'
    });
    db = openDatabase(':memory:');
    const repo = new AddonRepository(db, config);
    const fakeScanner = {
      getLiveProgress: () => ({ running: false, phase: 'idle' }),
      runScan: async () => {
        scanTriggeredCount += 1;
        return { scanId: 1, status: 'committed' };
      }
    };

    const dashboardRouter = createDashboardRouter({ repo, scanner: fakeScanner, config });
    const app = createApp({ repo, config, scanner: fakeScanner, dashboardRouter });
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(() => {
    server?.close();
    db?.close();
  });

  it('scopes wildcard CORS strictly to Stremio endpoints and omits it on /api/* and /', async () => {
    const manifestRes = await fetch(`${baseUrl}/manifest.json`);
    assert.equal(manifestRes.headers.get('access-control-allow-origin'), '*');

    const statusRes = await fetch(`${baseUrl}/api/status`);
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.headers.get('access-control-allow-origin'), null);

    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    assert.equal(htmlRes.headers.get('access-control-allow-origin'), null);
  });

  it('blocks cross-origin POST /api/refresh and enforces ADMIN_TOKEN when configured', async () => {
    // Cross-origin request blocked with 403
    const crossOrigin = await fetch(`${baseUrl}/api/refresh`, {
      method: 'POST',
      headers: {
        Origin: 'https://evil.example',
        Authorization: 'Bearer super-secret-token'
      }
    });
    assert.equal(crossOrigin.status, 403);

    // Sec-Fetch-Site: cross-site blocked with 403
    const crossSite = await fetch(`${baseUrl}/api/refresh`, {
      method: 'POST',
      headers: {
        'Sec-Fetch-Site': 'cross-site',
        Authorization: 'Bearer super-secret-token'
      }
    });
    assert.equal(crossSite.status, 403);

    // Missing token -> 401
    const noToken = await fetch(`${baseUrl}/api/refresh`, { method: 'POST' });
    assert.equal(noToken.status, 401);

    // Valid token -> 202 Accepted
    const ok = await fetch(`${baseUrl}/api/refresh`, {
      method: 'POST',
      headers: { Authorization: 'Bearer super-secret-token' }
    });
    assert.equal(ok.status, 202);
    assert.equal(scanTriggeredCount, 1);
  });
});
