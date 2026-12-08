import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { loadConfig } from '../src/config.js';
import { openDatabase } from '../src/db/database.js';
import { AddonRepository } from '../src/db/repository.js';
import { VodStore } from '../src/vod/vodStore.js';
import { loadOrCreateRelaySecret } from '../src/server/streamRelay.js';
import { createDashboardRouter, maskStreamUrl } from '../src/server/dashboardRoutes.js';
import { createApp } from '../src/server/index.js';
import { closePinnedAgent } from '../src/security/ssrf.js';

describe('Full Audit Improvements (Relay Failover/Cap, SQLite FTS5 VOD, Hygiene, Favorites, Group Hide, Masking)', () => {
  after(async () => {
    await closePinnedAgent();
  });

  it('persists relay signing secret with 0600 permissions across restarts', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-secret-test-'));
    try {
      const s1 = loadOrCreateRelaySecret({ dataDir: tmp });
      const s2 = loadOrCreateRelaySecret({ dataDir: tmp });
      assert.equal(s1, s2);
      assert.ok(s1.length >= 64);
      const stat = fs.statSync(path.join(tmp, 'relay-secret'));
      assert.equal(stat.mode & 0o077, 0, 'relay-secret must be owner-only (0600)');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('supports relay mirror auto-failover and concurrent connection caps', async () => {
    let holdRes = null;
    const upstream = http.createServer((req, res) => {
      if (req.url === '/m1.ts') {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      if (req.url === '/m2.ts') {
        res.writeHead(200, { 'Content-Type': 'video/mp2t' });
        res.end(Buffer.alloc(64, 0x47));
        return;
      }
      if (req.url === '/slow.ts') {
        res.writeHead(200, { 'Content-Type': 'video/mp2t' });
        res.write(Buffer.alloc(16, 0x47));
        holdRes = res;
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
    const upBase = `http://127.0.0.1:${upstream.address().port}`;

    const config = loadConfig({
      DB_PATH: ':memory:',
      TRUSTED_PRIVATE_CIDRS: '127.0.0.1/32',
      ENABLE_STREAM_RELAY: 'true',
      RELAY_MAX_CONCURRENT: '1'
    });
    const db = openDatabase(':memory:');
    const repo = new AddonRepository(db, config);

    const saved = repo.upsertChannelsAndSourcesBatch([
      {
        channelId: 'docsrc_fail', canonicalKey: 'fail', displayName: 'Sports HD', groupName: 'Sports', logoUrl: null,
        url: `${upBase}/m1.ts`, originType: 'local_doc', parentSourceId: null, sourceFile: 'tv.txt',
        rawName: 'Mirror 1', rawGroup: 'Sports', rawTvgId: 'fail', rawTvgName: 'Sports HD', rawLogo: null, headers: null
      },
      {
        channelId: 'docsrc_fail', canonicalKey: 'fail', displayName: 'Sports HD', groupName: 'Sports', logoUrl: null,
        url: `${upBase}/m2.ts`, originType: 'local_doc', parentSourceId: null, sourceFile: 'tv.txt',
        rawName: 'Mirror 2', rawGroup: 'Sports', rawTvgId: 'fail', rawTvgName: 'Sports HD', rawLogo: null, headers: null
      },
      {
        channelId: 'docsrc_slow', canonicalKey: 'slow', displayName: 'Slow TV', groupName: 'News', logoUrl: null,
        url: `${upBase}/slow.ts`, originType: 'local_doc', parentSourceId: null, sourceFile: 'tv.txt',
        rawName: 'Slow TV', rawGroup: 'News', rawTvgId: 'slow', rawTvgName: 'Slow TV', rawLogo: null, headers: null
      }
    ]);
    db.prepare(`UPDATE sources SET is_active = 1, stage = 'playable', source_type = 'direct_media', resolution = '1080p', video_codec = 'h264', latency_ms = 20 WHERE id = ?`).run(saved[0].sourceId);
    db.prepare(`UPDATE sources SET is_active = 1, stage = 'playable', source_type = 'direct_media', resolution = '720p', video_codec = 'h264', latency_ms = 50 WHERE id = ?`).run(saved[1].sourceId);
    db.prepare(`UPDATE sources SET is_active = 1, stage = 'playable', source_type = 'direct_media', resolution = '1080p', video_codec = 'h264', latency_ms = 30 WHERE id = ?`).run(saved[2].sourceId);

    const app = createApp({ repo, config });
    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;

    try {
      // 1. Relay auto-failover: Mirror #1 returns 403 -> relay seamlessly serves Mirror #2!
      const streams = await (await fetch(`${base}/stream/tv/docsrc_fail.json`)).json();
      const firstRelay = streams.streams.find((s) => s.url.includes('/play/'));
      assert.ok(firstRelay);
      const failoverRes = await fetch(firstRelay.url);
      assert.equal(failoverRes.status, 200);
      assert.equal((await failoverRes.arrayBuffer()).byteLength, 64);

      // 2. Concurrent connection cap: RELAY_MAX_CONCURRENT=1 rejects 2nd simultaneous stream with 503
      const slowStreams = await (await fetch(`${base}/stream/tv/docsrc_slow.json`)).json();
      const slowRelay = slowStreams.streams.find((s) => s.url.includes('/play/'));
      const ac = new AbortController();
      const firstReq = fetch(slowRelay.url, { signal: ac.signal });
      const firstResp = await firstReq;
      assert.equal(firstResp.status, 200);
      const secondResp = await fetch(firstRelay.url);
      assert.equal(secondResp.status, 503);
      holdRes?.end();
      ac.abort();
      await firstResp.body?.cancel().catch(() => {});
    } finally {
      holdRes?.end();
      server.close();
      upstream.close();
      db.close();
    }
  });

  it('builds and reloads SQLite FTS5 VOD index instantaneously with multi-token search and O(1) series lookup', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vod-fts-test-'));
    const cachePath = path.join(tmp, 'vod-cache.json');
    const indexDbPath = path.join(tmp, 'vod-index.sqlite');
    try {
      const pid = '1234567890ab';
      fs.writeFileSync(cachePath, JSON.stringify({
        version: 1,
        generatedAt: '2026-12-08T00:00:00.000Z',
        portals: [{ id: pid, host: 'vod.example', url: 'https://vod.example/player_api.php?username=u&password=p', kbPerSec: 2048 }],
        movies: [
          { id: `docvod_${pid}_1`, kind: 'movie', portalId: pid, name: 'The Dark Knight', group: 'Action', year: 2008, imdbId: 'tt0468569', director: 'Christopher Nolan', streamUrl: 'https://vod.example/movie/u/p/1.mp4', isAdult: false },
          { id: `docvod_${pid}_2`, kind: 'movie', portalId: pid, name: 'Dark Waters', group: 'Drama', year: 2019, streamUrl: 'https://vod.example/movie/u/p/2.mp4', isAdult: false },
          { id: `docvod_${pid}_3`, kind: 'movie', portalId: pid, name: 'After Hours', group: '18+ Adult', year: 2021, streamUrl: 'https://vod.example/movie/u/p/3.mp4', isAdult: true }
        ],
        series: [
          { id: `docseries_${pid}_9`, kind: 'series', portalId: pid, xtreamSeriesId: '9', name: 'Chernobyl', group: 'Drama', year: 2019, imdbId: 'tt7366338', isAdult: false }
        ]
      }));

      // First load builds vod-index.sqlite
      const store1 = new VodStore({ cachePath, indexDbPath });
      const res1 = store1.reload({ initialize: true });
      assert.equal(res1.rebuiltIndex, true);
      assert.equal(fs.existsSync(indexDbPath), true);
      assert.equal(store1.counts().movies, 3);
      assert.equal(store1.counts().adultMovies, 1);
      assert.equal(store1.counts().series, 1);

      // FTS5 multi-token prefix search
      const ftsMatch = store1.query('movie', { search: 'nolan knight' });
      assert.equal(ftsMatch.total, 1);
      assert.equal(ftsMatch.items[0].name, 'The Dark Knight');

      // IMDb & O(1) seriesStreams lookup
      assert.equal(store1.getMovieByImdb('tt0468569')?.name, 'The Dark Knight');
      assert.equal(store1.findByTitleYear('movie', 'The Dark Knight', 2008)?.id, `docvod_${pid}_1`);
      const epStreams = store1.seriesStreams(`docsep_${pid}_9_501_mp4`);
      assert.equal(epStreams.length, 1);
      assert.equal(epStreams[0].title, 'Chernobyl');
      store1.close();

      // Second load hits fast SQLite path without re-parsing JSON
      const store2 = new VodStore({ cachePath, indexDbPath });
      const res2 = store2.reload({ initialize: true });
      assert.equal(res2.fromIndex, true);
      assert.equal(store2.query('movie', { search: 'waters' }).total, 1);
      store2.close();
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('enforces Live TV hygiene, scan_results pruning, onlyNew scan filter, favorites, group hiding, persistent activity log, and URL masking', async () => {
    assert.equal(
      maskStreamUrl('http://host.example:8080/live/myuser/secretpass/1234.ts'),
      'http://host.example:8080/live/***/***/1234.ts'
    );
    assert.equal(
      maskStreamUrl('https://portal.example/get.php?username=bob&password=xyz&type=m3u'),
      'https://portal.example/get.php?username=***&password=***&type=m3u'
    );

    const TOKEN = 'audit-token';
    const config = loadConfig({ DB_PATH: ':memory:', ADMIN_TOKEN: TOKEN, SCAN_RESULTS_KEEP_SCANS: '2' });
    const db = openDatabase(':memory:');
    const repo = new AddonRepository(db, config);

    const saved = repo.upsertChannelsAndSourcesBatch([
      {
        channelId: 'docsrc_a', canonicalKey: 'a', displayName: 'Alpha TV', groupName: 'News', logoUrl: null,
        url: 'https://cdn.example/live/u/p/1.ts', originType: 'local_doc', parentSourceId: null, sourceFile: 'tv.txt',
        rawName: 'Alpha TV', rawGroup: 'News', rawTvgId: 'a', rawTvgName: 'Alpha', rawLogo: null, headers: null
      },
      {
        channelId: 'docsrc_z', canonicalKey: 'z', displayName: 'Zeta Sports', groupName: 'Sports', logoUrl: null,
        url: 'https://cdn.example/live/u/p/2.ts', originType: 'local_doc', parentSourceId: null, sourceFile: 'tv.txt',
        rawName: 'Zeta Sports', rawGroup: 'Sports', rawTvgId: 'z', rawTvgName: 'Zeta', rawLogo: null, headers: null
      },
      {
        channelId: 'docsrc_div', canonicalKey: 'div', displayName: '########## Sweden ##########', groupName: 'Sweden', logoUrl: null,
        url: 'https://cdn.example/brand/intro/sweden.ts', originType: 'local_doc', parentSourceId: null, sourceFile: 'tv.txt',
        rawName: '########## Sweden ##########', rawGroup: 'Sweden', rawTvgId: null, rawTvgName: null, rawLogo: null, headers: null
      },
      {
        channelId: 'docsrc_vod', canonicalKey: 'vod', displayName: 'Random Movie (2025)', groupName: 'VOD', logoUrl: null,
        url: 'https://cdn.example/movie/u/p/99.mp4', originType: 'local_doc', parentSourceId: null, sourceFile: 'tv.txt',
        rawName: 'Random Movie (2025)', rawGroup: 'VOD', rawTvgId: null, rawTvgName: null, rawLogo: null, headers: null
      },
      {
        channelId: 'docsrc_new', canonicalKey: 'new', displayName: 'Brand New Unchecked', groupName: 'News', logoUrl: null,
        url: 'https://cdn.example/live/u/p/3.ts', originType: 'local_doc', parentSourceId: null, sourceFile: 'tv.txt',
        rawName: 'Brand New Unchecked', rawGroup: 'News', rawTvgId: null, rawTvgName: null, rawLogo: null, headers: null
      }
    ]);
    const nowIso = new Date().toISOString();
    for (let i = 0; i < 4; i++) {
      db.prepare(`UPDATE sources SET is_active = 1, stage = 'playable', source_type = 'direct_media', video_codec = 'h264', audio_codec = 'aac', resolution = '1080p', last_checked_at = ? WHERE id = ?`)
        .run(nowIso, saved[i].sourceId);
    }

    // 1. Live TV hygiene cleanup deactivates promo divider & VOD-in-LiveTV
    const cleaned = repo.cleanupNonLiveActiveSources();
    assert.equal(cleaned, 2);

    // 2. onlyNew scan filter returns strictly the unchecked source
    const onlyNew = repo.getSourcesForScan({ onlyNew: true });
    assert.equal(onlyNew.length, 1);
    assert.equal(onlyNew[0].id, saved[4].sourceId);

    // 3. scan_results pruning keeps only the newest 2 scans
    for (let s = 1; s <= 4; s++) {
      const scanId = repo.createScan({ trigger: 'manual', totalUrls: 1, startedAt: nowIso });
      repo.recordScanResultsBatch(scanId, [{
        sourceId: saved[0].sourceId, stage: 'playable', sourceType: 'direct_media', checkedAt: nowIso
      }]);
    }
    const deleted = repo.pruneOldScanResults(2);
    assert.equal(deleted, 2);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM scan_results').get().c, 2);

    // 4. Dashboard API: Favorites pinning, Group hiding, Masked URLs, Persistent Activity Log
    const dashboardRouter = createDashboardRouter({ repo, scanner: null, config });
    const app = createApp({ repo, config, dashboardRouter });
    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;

    try {
      const headers = { 'Content-Type': 'application/json', 'X-Admin-Token': TOKEN };

      // Pin Zeta Sports -> should appear BEFORE Alpha TV in Stremio catalog
      const favRes = await fetch(`${base}/api/channels/docsrc_z/favorite`, {
        method: 'POST', headers, body: JSON.stringify({ favorite: true })
      });
      assert.equal(favRes.status, 200);
      const cat1 = await (await fetch(`${base}/catalog/tv/doc_tv_channels.json`)).json();
      assert.deepEqual(cat1.metas.map((m) => m.name), ['Zeta Sports', 'Alpha TV']);

      // Hide group "News" -> Alpha TV disappears from Stremio catalog & genres
      const hideRes = await fetch(`${base}/api/groups/toggle`, {
        method: 'POST', headers, body: JSON.stringify({ group: 'News', hidden: true })
      });
      assert.equal(hideRes.status, 200);
      const cat2 = await (await fetch(`${base}/catalog/tv/doc_tv_channels.json`)).json();
      assert.deepEqual(cat2.metas.map((m) => m.name), ['Zeta Sports']);

      // Sources API includes masked_url with credentials redacted
      const srcs = await (await fetch(`${base}/api/sources`)).json();
      const alphaSrc = srcs.items.find((s) => s.raw_name === 'Alpha TV');
      assert.equal(alphaSrc.masked_url, 'https://cdn.example/live/***/***/1.ts');

      // Activity log persisted in SQLite
      const status = await (await fetch(`${base}/api/status`)).json();
      assert.ok(status.activity.some((a) => a.message.includes('hidden from Stremio')));
    } finally {
      server.close();
      db.close();
    }
  });
});
