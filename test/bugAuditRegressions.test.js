import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { openDatabase } from '../src/db/database.js';
import { AddonRepository } from '../src/db/repository.js';
import { createDashboardRouter } from '../src/server/dashboardRoutes.js';
import { createApp } from '../src/server/index.js';
import { isIpAllowed } from '../src/security/ssrf.js';
import { VodStore } from '../src/vod/vodStore.js';
import { parseXmltvText } from '../src/checker/xmltvService.js';

describe('Full Project Bug Audit Regression Tests', () => {
  it('blocks IPv6 NAT64 local-use, 6to4, and IPv4-compatible cloud metadata bypasses even when allowPrivateHosts=true', () => {
    // Public IPv4 embedded inside NAT64 local-use or 6to4 must stay blocked by IPv6 rules
    assert.equal(isIpAllowed('64:ff9b:1::8.8.8.8', { allowPrivateHosts: false }).allowed, false);
    assert.equal(isIpAllowed('2002:0808:0808::1', { allowPrivateHosts: false }).allowed, false);
    // Cloud metadata embedded in IPv6 transition prefixes must ALWAYS be blocked even with allowPrivateHosts=true
    assert.equal(isIpAllowed('64:ff9b:1::169.254.169.254', { allowPrivateHosts: true }).allowed, false);
    assert.equal(isIpAllowed('2002:a9fe:a9fe::1', { allowPrivateHosts: true }).allowed, false);
    assert.equal(isIpAllowed('::169.254.169.254', { allowPrivateHosts: true }).allowed, false);
  });

  it('keeps HDHomeRun endpoints strictly loopback-only even when ALLOW_PRIVATE_HOSTS=true', async () => {
    const config = loadConfig({
      DB_PATH: ':memory:',
      ALLOW_PRIVATE_HOSTS: 'true',
      ADMIN_TOKEN: 'supersecret'
    });
    const db = openDatabase(':memory:');
    const repo = new AddonRepository(db, config);
    const app = createApp({ repo, config });

    // Invoke Express app with a spoofed remote socket address to confirm non-loopback is rejected
    const invoke = (urlPath, remoteAddress) =>
      new Promise((resolve) => {
        const req = new http.IncomingMessage({ remoteAddress });
        req.url = urlPath;
        req.method = 'GET';
        req.headers = { host: '192.168.1.50:7000' };
        let body = '';
        const res = {
          statusCode: 200,
          headers: {},
          setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
          getHeader(k) { return this.headers[k.toLowerCase()]; },
          removeHeader(k) { delete this.headers[k.toLowerCase()]; },
          status(code) { this.statusCode = code; return this; },
          json(obj) { body = JSON.stringify(obj); this.end(); return this; },
          send(txt) { body = String(txt); this.end(); return this; },
          write(chunk) { body += String(chunk); },
          end(chunk) {
            if (chunk) body += String(chunk);
            resolve({ status: this.statusCode, body });
          }
        };
        app(req, res, () => resolve({ status: 404, body: '' }));
      });

    try {
      const remoteDiscover = await invoke('/discover.json', '192.168.1.99');
      assert.equal(remoteDiscover.status, 403);
      const remoteLineup = await invoke('/lineup.json', '192.168.1.99');
      assert.equal(remoteLineup.status, 403);
      const localDiscover = await invoke('/discover.json', '127.0.0.1');
      assert.equal(localDiscover.status, 200);
    } finally {
      db.close();
    }
  });

  it('supports favoritesOnly, Unknown error & truncated errorFilter, and skips muted hosts in getSourcesForScan', () => {
    const config = loadConfig({ DB_PATH: ':memory:' });
    const db = openDatabase(':memory:');
    const repo = new AddonRepository(db, config);

    try {
      const saved = repo.upsertChannelsAndSourcesBatch([
        {
          channelId: 'ch_fav', canonicalKey: 'fav', displayName: 'Fav Channel', groupName: 'News', logoUrl: null,
          url: 'http://good.example.com/1.m3u8', originType: 'local_doc', parentSourceId: null, sourceFile: 'tv.txt',
          rawName: 'Fav Channel', rawGroup: 'News', rawTvgId: 'fav', rawTvgName: 'Fav Channel', rawLogo: null, headers: null
        },
        {
          channelId: 'ch_muted', canonicalKey: 'muted', displayName: 'Muted Host Ch', groupName: 'News', logoUrl: null,
          url: 'http://flaky.example.com/2.m3u8', originType: 'local_doc', parentSourceId: null, sourceFile: 'tv.txt',
          rawName: 'Muted Host Ch', rawGroup: 'News', rawTvgId: 'muted', rawTvgName: 'Muted Host Ch', rawLogo: null, headers: null
        },
        {
          channelId: 'ch_dead1', canonicalKey: 'dead1', displayName: 'Dead Null Err', groupName: 'News', logoUrl: null,
          url: 'http://dead1.example.com/3.m3u8', originType: 'local_doc', parentSourceId: null, sourceFile: 'tv.txt',
          rawName: 'Dead Null Err', rawGroup: 'News', rawTvgId: null, rawTvgName: null, rawLogo: null, headers: null
        },
        {
          channelId: 'ch_dead2', canonicalKey: 'dead2', displayName: 'Dead Long Err', groupName: 'News', logoUrl: null,
          url: 'http://dead2.example.com/4.m3u8', originType: 'local_doc', parentSourceId: null, sourceFile: 'tv.txt',
          rawName: 'Dead Long Err', rawGroup: 'News', rawTvgId: null, rawTvgName: null, rawLogo: null, headers: null
        }
      ]);

      db.prepare(`UPDATE sources SET is_active = 1, stage = 'playable', source_type = 'hls' WHERE id IN (?, ?)`).run(
        saved[0].sourceId,
        saved[1].sourceId
      );
      db.prepare(`UPDATE sources SET stage = 'dead', last_error = NULL WHERE id = ?`).run(saved[2].sourceId);
      db.prepare(`UPDATE sources SET stage = 'dead', last_error = ? WHERE id = ?`).run(
        'HTTP 503 Service Temporarily Unavailable from upstream edge node xyz-9999',
        saved[3].sourceId
      );

      repo.setChannelFavorite('ch_fav', true);
      const favPage = repo.queryChannelsPaginated({ favoritesOnly: true, page: 1, pageSize: 20 });
      assert.equal(favPage.total, 1);
      assert.equal(favPage.items[0].id, 'ch_fav');
      assert.equal(favPage.items[0].streams[0].rawTvgId, 'fav');

      // Unknown error filter matches NULL/empty last_error
      const unkRes = repo.querySourcesPaginated({ errorFilter: 'Unknown error', page: 1, pageSize: 20 });
      assert.ok(unkRes.items.some((r) => r.id === saved[2].sourceId));

      // Truncated '...' errorFilter matches full last_error prefix
      const truncRes = repo.querySourcesPaginated({
        errorFilter: 'HTTP 503 Service Temporarily Unavailable...',
        page: 1,
        pageSize: 20
      });
      assert.ok(truncRes.items.some((r) => r.id === saved[3].sourceId));

      // Muted host is skipped by getSourcesForScan
      repo.setHostMuted('flaky.example.com', true, 'maintenance');
      const scanList = repo.getSourcesForScan();
      assert.equal(scanList.some((s) => s.url.includes('flaky.example.com')), false);
      assert.equal(scanList.some((s) => s.url.includes('good.example.com')), true);
    } finally {
      db.close();
    }
  });

  it('preserves unfiltered 1-based numId in non-SQLite VodStore.listForXtream when filtered by category', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vod-numid-test-'));
    const cacheFile = path.join(tmpDir, 'vod-cache.json');
    try {
      const payload = {
        version: 1,
        portals: [{ id: 'p1', url: 'http://portal.example.com/player_api.php?username=u&password=p', host: 'portal.example.com' }],
        movies: [
          { id: 'vod_m1', kind: 'movie', name: 'Alpha Movie', group: 'Action', isAdult: false, portalId: 'p1', streamId: '101', ext: 'mp4' },
          { id: 'vod_m2', kind: 'movie', name: 'Beta Movie', group: 'Drama', isAdult: false, portalId: 'p1', streamId: '102', ext: 'mp4' },
          { id: 'vod_m3', kind: 'movie', name: 'Gamma Movie', group: 'Comedy', isAdult: false, portalId: 'p1', streamId: '103', ext: 'mp4' }
        ],
        series: []
      };
      fs.writeFileSync(cacheFile, JSON.stringify(payload), 'utf8');
      const store = new VodStore({ cachePath: cacheFile, sqlitePath: path.join(tmpDir, 'missing.sqlite') });
      store.load();

      const filtered = store.listForXtream('movie', { category: 'Comedy' });
      assert.equal(filtered.length, 1);
      assert.equal(filtered[0].id, 'vod_m3');
      assert.equal(filtered[0].numId, 3);
      const resolved = store.getItemByNumId('movie', filtered[0].numId);
      assert.equal(resolved?.id, 'vod_m3');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('records exactly one QoS attempt per single-client relay stream and honors live enableStreamRelay toggle', async () => {
    const upstream = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'video/mp2t' });
      res.end(Buffer.alloc(2048, 0x47));
    });
    await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
    const upBase = `http://127.0.0.1:${upstream.address().port}`;

    // Start with ENABLE_STREAM_RELAY=false to verify live runtime toggle without restart
    const config = loadConfig({
      DB_PATH: ':memory:',
      TRUSTED_PRIVATE_CIDRS: '127.0.0.1/32',
      ENABLE_STREAM_RELAY: 'false',
      RELAY_MULTIPLEX: 'false'
    });
    const db = openDatabase(':memory:');
    const repo = new AddonRepository(db, config);
    const saved = repo.upsertChannelsAndSourcesBatch([
      {
        channelId: 'docsrc_qos1', canonicalKey: 'qos1', displayName: 'QoS Test HD', groupName: 'News', logoUrl: null,
        url: `${upBase}/live.ts`, originType: 'local_doc', parentSourceId: null, sourceFile: 'tv.txt',
        rawName: 'QoS Test HD', rawGroup: 'News', rawTvgId: 'qos1', rawTvgName: 'QoS Test HD', rawLogo: null, headers: null
      }
    ]);
    db.prepare(`UPDATE sources SET is_active = 1, stage = 'playable', source_type = 'direct_media' WHERE id = ?`).run(saved[0].sourceId);

    const dashboardRouter = createDashboardRouter({ repo, scanner: null, config });
    const app = createApp({ repo, config, dashboardRouter });
    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;

    try {
      // Toggle relay ON live at runtime (without rebuilding Express app)
      config.enableStreamRelay = true;
      const streamRes = await (await fetch(`${base}/stream/tv/docsrc_qos1.json`)).json();
      const relayEntry = streamRes.streams.find((s) => s.url.includes('/play/'));
      assert.ok(relayEntry, 'Expected /play/ URL after live toggle');

      const resp = await fetch(relayEntry.url);
      assert.equal(resp.status, 200);
      await resp.arrayBuffer();

      // Wait briefly for close/finish handlers
      await new Promise((r) => setTimeout(r, 50));
      const row = db
        .prepare('SELECT play_attempts, play_successes, play_failures FROM source_qos WHERE source_id = ?')
        .get(saved[0].sourceId);
      assert.equal(row.play_attempts, 1, 'Single playback must record exactly 1 QoS attempt (not double-counted)');
      assert.equal(row.play_successes, 1);
      assert.equal(row.play_failures, 0);
    } finally {
      server.close();
      upstream.close();
      db.close();
    }
  });

  it('safely handles out-of-range numeric XML entities in parseXmltvText without throwing', () => {
    const xml = `<tv><programme channel="ch1" start="20261208100000 +0000" stop="20261208110000 +0000"><title>Bad &#99999999; &amp; &#x110000; Show</title></programme></tv>`;
    const programs = parseXmltvText(xml, { nowMs: Date.parse('2026-12-08T10:30:00Z') });
    assert.equal(programs.length, 1);
    assert.ok(programs[0].title.includes('&'));
  });

  it('authenticates SSE /api/events via ?token= query parameter when ADMIN_TOKEN is set remotely', async () => {
    const config = loadConfig({ DB_PATH: ':memory:', ADMIN_TOKEN: 'sse-token-123' });
    const db = openDatabase(':memory:');
    const repo = new AddonRepository(db, config);
    const dashboardRouter = createDashboardRouter({ repo, scanner: null, config });
    const app = createApp({ repo, config, dashboardRouter });

    const reqRemote = (urlPath) =>
      new Promise((resolve) => {
        const req = new http.IncomingMessage({ remoteAddress: '10.0.0.5' });
        req.url = urlPath;
        req.method = 'GET';
        req.headers = { host: '10.0.0.1:7000' };
        const res = {
          statusCode: 200,
          headers: {},
          setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
          getHeader(k) { return this.headers[k.toLowerCase()]; },
          removeHeader(k) { delete this.headers[k.toLowerCase()]; },
          flushHeaders() {
            // Immediately close connection on SSE header flush so test finishes cleanly
            resolve({ status: this.statusCode, contentType: this.headers['content-type'] });
            req.emit('close');
          },
          status(code) { this.statusCode = code; return this; },
          json() { resolve({ status: this.statusCode }); return this; },
          send() { resolve({ status: this.statusCode }); return this; },
          write() {},
          end() { resolve({ status: this.statusCode }); }
        };
        app(req, res, () => resolve({ status: 404 }));
      });

    try {
      const noToken = await reqRemote('/api/events');
      assert.equal(noToken.status, 401);

      const withQueryToken = await reqRemote('/api/events?token=sse-token-123');
      assert.equal(withQueryToken.status, 200);
      assert.match(withQueryToken.contentType || '', /text\/event-stream/);
    } finally {
      db.close();
    }
  });
});
