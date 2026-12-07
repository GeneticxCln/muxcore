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
  let repo;
  let scanTriggeredCount = 0;

  before(async () => {
    const config = loadConfig({
      DB_PATH: ':memory:',
      ADMIN_TOKEN: 'super-secret-token'
    });
    db = openDatabase(':memory:');
    repo = new AddonRepository(db, config);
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

  it('reports provider hosts with per-host active channel and stream counts', async () => {
    repo.upsertChannelsAndSourcesBatch([
      {
        channelId: 'docsrc_pa1', canonicalKey: 'pa1', displayName: 'Provider A One', groupName: 'News', logoUrl: null,
        url: 'https://provider-a.example/one.ts', originType: 'local_doc', parentSourceId: null, sourceFile: 'doc/test.txt',
        rawName: 'Provider A One', rawGroup: 'News', rawTvgId: 'pa1', rawTvgName: 'Provider A One', rawLogo: null, headers: null
      },
      {
        channelId: 'docsrc_pa2', canonicalKey: 'pa2', displayName: 'Provider A Two', groupName: 'News', logoUrl: null,
        url: 'https://provider-a.example/two.ts', originType: 'local_doc', parentSourceId: null, sourceFile: 'doc/test.txt',
        rawName: 'Provider A Two', rawGroup: 'News', rawTvgId: 'pa2', rawTvgName: 'Provider A Two', rawLogo: null, headers: null
      },
      {
        channelId: 'docsrc_pb1', canonicalKey: 'pb1', displayName: 'Provider B One', groupName: 'Sports', logoUrl: null,
        url: 'https://provider-b.example/one.ts', originType: 'local_doc', parentSourceId: null, sourceFile: 'doc/test.txt',
        rawName: 'Provider B One', rawGroup: 'Sports', rawTvgId: 'pb1', rawTvgName: 'Provider B One', rawLogo: null, headers: null
      }
    ]);
    db.prepare(`UPDATE sources SET is_active = 1, stage = 'playable'`).run();

    const diagnostics = {
      enabled: true,
      budget: 5000,
      perPlaylistParseLimit: 104,
      playlistsDiscovered: 3,
      uniqueEntriesDiscovered: 1500,
      entriesSelected: 900,
      entriesExtracted: 900,
      notSelected: 600,
      cappedPlaylists: 2,
      truncatedPlaylists: 1,
      depthLimitedPlaylists: 0,
      limitedPlaylistCount: 2,
      limitedPlaylists: [
        { host: 'playlist-a.example', entriesSeen: 104, parseLimit: 104, truncated: false, parseCapped: true },
        { host: 'playlist-b.example', entriesSeen: 200, parseLimit: 104, truncated: true, parseCapped: false }
      ],
      budgetExhausted: true,
      timeLimitReached: false,
      complete: false
    };
    const nowIso = new Date().toISOString();
    db.prepare(
      `INSERT INTO scans (trigger, started_at, finished_at, status, expansion_diagnostics)
       VALUES (?, ?, ?, 'committed', ?)`
    ).run('startup', nowIso, nowIso, JSON.stringify(diagnostics));

    const statusRes = await fetch(`${baseUrl}/api/status`);
    const data = await statusRes.json();
    assert.deepEqual(data.providerBreakdown, [
      { hostname: 'provider-a.example', activeChannels: 2, activeStreams: 2 },
      { hostname: 'provider-b.example', activeChannels: 1, activeStreams: 1 }
    ]);
    assert.equal(data.counts.active_channels, 3);
    assert.equal(data.counts.active_sources, 3);
    assert.deepEqual(JSON.parse(data.recentScans[0].expansion_diagnostics), diagnostics);

    const html = await (await fetch(`${baseUrl}/`)).text();
    assert.match(html, /Providers by Active Channels/);
    assert.match(html, /id="providersBody"/);
    assert.match(html, /Expansion Diagnostics \(Latest Scan\)/);
    assert.match(html, /id="expansionBody"/);
    assert.match(html, /id="expansionPlaylistsBody"/);
    assert.match(html, /id="expansionWarning"/);
  });
});
