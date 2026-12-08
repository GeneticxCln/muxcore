import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { loadConfig } from '../src/config.js';
import { openDatabase } from '../src/db/database.js';
import { AddonRepository } from '../src/db/repository.js';
import { VodStore } from '../src/vod/vodStore.js';
import { probePortalHealth } from '../src/vod/xtreamVod.js';
import { createDashboardRouter } from '../src/server/dashboardRoutes.js';
import { createApp } from '../src/server/index.js';
import { verifyStage4Playable, killAllPlaybackChildren } from '../src/checker/playbackStage.js';
import { closePinnedAgent } from '../src/security/ssrf.js';

describe('Smart Dashboard APIs & Content Surfacing', () => {
  let tmpDir;
  let db;
  let repo;
  let vod;
  let server;
  let baseUrl;
  let abortedFlag = false;
  const TOKEN = 'dash-test-token';

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-dash-test-'));
    const docDir = path.join(tmpDir, 'doc');
    const dataDir = path.join(tmpDir, 'data');
    fs.mkdirSync(docDir, { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(docDir, 'tv.txt'), '#EXTM3U\n#EXTINF:-1,Seed\nhttps://a.example/1.ts\n');

    const vodCachePath = path.join(dataDir, 'vod-cache.json');
    fs.writeFileSync(vodCachePath, JSON.stringify({
      version: 1,
      generatedAt: '2026-12-08T00:00:00.000Z',
      portals: [{ id: '1234567890ab', host: 'vod.example', url: 'https://vod.example/player_api.php?username=u&password=secret' }],
      movies: [
        {
          id: 'docvod_1234567890ab_1', kind: 'movie', portalId: '1234567890ab',
          name: 'Inception', group: 'Sci-Fi', year: 2010, rating: 8.8,
          director: 'Christopher Nolan', cast: 'Leonardo DiCaprio',
          streamUrl: 'https://vod.example/movie/u/secret/1.mp4', isAdult: false
        },
        {
          id: 'docvod_1234567890ab_2', kind: 'movie', portalId: '1234567890ab',
          name: 'Midnight Show', group: '18+ Movies', year: 2022, rating: 6.1,
          streamUrl: 'https://vod.example/movie/u/secret/2.mp4', isAdult: true
        }
      ],
      series: [
        {
          id: 'docseries_1234567890ab_9', kind: 'series', portalId: '1234567890ab', xtreamSeriesId: '9',
          name: 'Breaking Bad', group: 'Drama', year: 2008, rating: 9.5,
          director: 'Vince Gilligan', cast: 'Bryan Cranston', isAdult: false
        }
      ]
    }));

    const config = loadConfig({
      DOC_DIR: docDir,
      DATA_DIR: dataDir,
      DB_PATH: ':memory:',
      ADMIN_TOKEN: TOKEN
    });
    db = openDatabase(':memory:');
    repo = new AddonRepository(db, config);
    vod = new VodStore({ cachePath: vodCachePath }).load();

    // Seed grouped Live TV channels (2 mirrors with distinct raw_name) + 1 orphaned dead source
    const saved = repo.upsertChannelsAndSourcesBatch([
      {
        channelId: 'docsrc_ch1', canonicalKey: 'tvg:cnn', displayName: 'CNN Primary', groupName: 'News',
        logoUrl: 'https://img.example/cnn.png', url: 'https://cdn.example/cnn-1080.ts',
        originType: 'local_doc', parentSourceId: null, sourceFile: 'tv.txt',
        rawName: 'CNN 1080p Main', rawGroup: 'News', rawTvgId: 'cnn', rawTvgName: 'CNN', rawLogo: null, headers: null
      },
      {
        channelId: 'docsrc_ch1', canonicalKey: 'tvg:cnn', displayName: 'CNN Primary', groupName: 'News',
        logoUrl: 'https://img.example/cnn.png', url: 'https://cdn.example/cnn-backup.m3u8',
        originType: 'local_doc', parentSourceId: null, sourceFile: 'tv.txt',
        rawName: 'CNN Special Backup Mirror', rawGroup: 'News HD', rawTvgId: 'cnn', rawTvgName: 'CNN', rawLogo: null, headers: null
      },
      {
        channelId: 'docsrc_orphan', canonicalKey: 'tvg:orphan', displayName: 'Old Dead', groupName: 'Old',
        logoUrl: null, url: 'https://cdn.example/old.ts',
        originType: 'local_doc', parentSourceId: null, sourceFile: 'tv.txt',
        rawName: 'Old Dead', rawGroup: 'Old', rawTvgId: 'orphan', rawTvgName: 'Old', rawLogo: null, headers: null
      }
    ]);
    db.prepare(`UPDATE sources SET is_active = 1, stage = 'playable', source_type = 'direct_media', resolution = '1080p', video_codec = 'h264', latency_ms = 42 WHERE id = ?`).run(saved[0].sourceId);
    db.prepare(`UPDATE sources SET is_active = 1, stage = 'playable', source_type = 'hls', resolution = '720p', video_codec = 'h264', latency_ms = 85 WHERE id = ?`).run(saved[1].sourceId);
    db.prepare(`UPDATE sources SET is_active = 0, stage = 'dead', present_in_doc = 0, last_error = 'HTTP 404' WHERE id = ?`).run(saved[2].sourceId);

    const nowIso = new Date().toISOString();
    db.prepare(`INSERT INTO scans (trigger, started_at, finished_at, status, doc_snapshot_complete) VALUES ('manual', ?, ?, 'committed', 1)`).run(nowIso, nowIso);

    const fakeScanner = {
      getLiveProgress: () => ({ running: true, phase: 'verifying', totalQueued: 10, httpCompleted: 4, playbackQueued: 0, playbackCompleted: 0, playableFound: 2 }),
      abort: () => { abortedFlag = true; },
      runScan: async () => ({ scanId: 2, status: 'committed', counts: { playableCount: 2 } })
    };

    const dashboardRouter = createDashboardRouter({ repo, scanner: fakeScanner, config, vod });
    const app = createApp({ repo, config, scanner: fakeScanner, dashboardRouter, vod });
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    killAllPlaybackChildren();
    server?.close();
    db?.close();
    await closePinnedAgent();
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('surfaces all Live TV + VOD content and supports mirror-name & rich VOD search', async () => {
    // Live TV search finds channel by grouped mirror's raw_name
    const mirrorSearch = await (await fetch(`${baseUrl}/catalog/tv/doc_tv_channels/search=Special%20Backup.json`)).json();
    assert.equal(mirrorSearch.metas.length, 1);
    assert.equal(mirrorSearch.metas[0].name, 'CNN Primary');

    // VOD search matches director / cast / year via pre-indexed searchText
    const byDirector = await (await fetch(`${baseUrl}/catalog/movie/doc_vod_movies/search=Christopher%20Nolan.json`)).json();
    assert.equal(byDirector.metas.length, 1);
    assert.equal(byDirector.metas[0].name, 'Inception');

    const byCast = await (await fetch(`${baseUrl}/catalog/series/doc_vod_series/search=Bryan%20Cranston.json`)).json();
    assert.equal(byCast.metas.length, 1);
    assert.equal(byCast.metas[0].name, 'Breaking Bad');

    // Dashboard /api/status reports accurate surfacing totals and smart insights
    const status = await (await fetch(`${baseUrl}/api/status`)).json();
    assert.equal(status.surfacing.liveChannels, 1);
    assert.equal(status.surfacing.liveStreams, 2);
    assert.equal(status.surfacing.movies, 1);
    assert.equal(status.surfacing.nsfwMovies, 1);
    assert.equal(status.surfacing.series, 1);
    assert.equal(status.surfacing.totalItems, 4);
    assert.ok(Array.isArray(status.insights) && status.insights.length > 0);
  });

  it('serves analytics, channel explorer, VOD browser (without leaking credentials), and M3U export', async () => {
    const analytics = await (await fetch(`${baseUrl}/api/analytics`)).json();
    assert.equal(analytics.qualities.length, 2);
    assert.equal(analytics.protocols.length, 2);
    assert.equal(analytics.healthFlags.prunableInactive, 1);
    assert.equal(analytics.docFiles.some((f) => f.name === 'tv.txt'), true);

    const channels = await (await fetch(`${baseUrl}/api/channels?search=Backup`)).json();
    assert.equal(channels.total, 1);
    assert.equal(channels.items[0].streams.length, 2);

    const vodBrowse = await (await fetch(`${baseUrl}/api/vod/browse?catalog=movies&search=Nolan`)).json();
    assert.equal(vodBrowse.total, 1);
    assert.equal(vodBrowse.items[0].name, 'Inception');
    assert.equal(JSON.stringify(vodBrowse).includes('secret'), false, 'VOD browse must never leak portal credentials');

    const m3uRes = await fetch(`${baseUrl}/api/export/m3u?onePerChannel=1`);
    assert.equal(m3uRes.status, 200);
    const m3uText = await m3uRes.text();
    assert.match(m3uText, /^#EXTM3U/);
    assert.match(m3uText, /cnn-1080\.ts/);
    assert.doesNotMatch(m3uText, /cnn-backup\.m3u8/);
  });

  it('enforces ADMIN_TOKEN on mutating smart controls: toggle, prune-dead, doc regenerate, vod reload, and scan abort', async () => {
    // Missing token -> 401
    const unauth = await fetch(`${baseUrl}/api/sources/prune-dead`, { method: 'POST' });
    assert.equal(unauth.status, 401);

    const authHeaders = { 'X-Admin-Token': TOKEN, 'Content-Type': 'application/json' };

    // Dry-run doc regeneration
    const regen = await (await fetch(`${baseUrl}/api/doc/regenerate`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ dryRun: true, onePerChannel: true })
    })).json();
    assert.equal(regen.dryRun, true);
    assert.equal(regen.streamUrls, 1);

    // Toggle source off & back on
    const srcId = db.prepare(`SELECT id FROM sources WHERE url = 'https://cdn.example/cnn-backup.m3u8'`).get().id;
    const offRes = await (await fetch(`${baseUrl}/api/sources/${srcId}/toggle`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ active: false })
    })).json();
    assert.equal(offRes.source.is_active, 0);

    const onRes = await (await fetch(`${baseUrl}/api/sources/${srcId}/toggle`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ active: true })
    })).json();
    assert.equal(onRes.source.is_active, 1);

    // Prune orphaned inactive dead sources
    const pruned = await (await fetch(`${baseUrl}/api/sources/prune-dead`, {
      method: 'POST',
      headers: authHeaders
    })).json();
    assert.equal(pruned.deletedSources, 1);
    assert.equal(pruned.deletedChannels, 1);

    // VOD hot-reload
    const vodReload = await (await fetch(`${baseUrl}/api/vod/reload`, {
      method: 'POST',
      headers: authHeaders
    })).json();
    assert.equal(vodReload.ok, true);
    assert.equal(vodReload.counts.movies, 2);

    // Abort active scan
    const abortRes = await (await fetch(`${baseUrl}/api/scan/abort`, {
      method: 'POST',
      headers: authHeaders
    })).json();
    assert.equal(abortRes.status, 'aborting');
    assert.equal(abortedFlag, true);
  });

  it('refreshes live HLS playlist in Stage 4 when a saved segment rotated off with 404', async () => {
    const sampleFile = path.join(tmpDir, 'live.ts');
    execFileSync('ffmpeg', [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'testsrc=duration=1.5:size=320x240:rate=15',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.5',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '64k',
      '-f', 'mpegts', sampleFile
    ]);
    const tsBuf = fs.readFileSync(sampleFile);

    let playlistRefreshed = false;
    const hlsServer = http.createServer((req, res) => {
      if (req.url === '/seg-expired.ts') {
        res.writeHead(404);
        res.end('Rotated out');
        return;
      }
      if (req.url === '/media.m3u8') {
        playlistRefreshed = true;
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end('#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:2\n#EXTINF:1.5,\n/seg-fresh.ts\n');
        return;
      }
      if (req.url === '/seg-fresh.ts') {
        res.writeHead(200, { 'Content-Type': 'video/mp2t' });
        res.end(tsBuf);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise((r) => hlsServer.listen(0, '127.0.0.1', r));
    const hlsBase = `http://127.0.0.1:${hlsServer.address().port}`;
    try {
      const cfg = loadConfig({ DB_PATH: ':memory:', TRUSTED_PRIVATE_CIDRS: '127.0.0.1/32' });
      const res = await verifyStage4Playable(
        {
          kind: 'hls',
          playlistUrl: `${hlsBase}/media.m3u8`,
          initUrl: null,
          segmentUrls: [`${hlsBase}/seg-expired.ts`],
          sourceOrigin: hlsBase,
          headers: {}
        },
        cfg
      );
      assert.equal(playlistRefreshed, true, 'Stage 4 should refresh the live HLS playlist after 404');
      assert.equal(res.playable, true);
      assert.equal(res.videoCodec, 'h264');
    } finally {
      hlsServer.close();
    }
  });

  it('excludes audio-only Live TV sources, omits notWebReady on MP4 VOD, exposes multi-portal VOD mirrors, and probes VOD portal health', async () => {
    // 1. Audio-only Live TV source (video_codec=NULL, audio_codec='aac') must not surface in Stremio
    const [audioOnly] = repo.upsertChannelsAndSourcesBatch([{
      channelId: 'docsrc_radio', canonicalKey: 'tvg:radio', displayName: 'Audio Only Radio', groupName: 'Radio',
      logoUrl: null, url: 'https://cdn.example/radio.ts', originType: 'local_doc', parentSourceId: null,
      sourceFile: 'tv.txt', rawName: 'Audio Only Radio', rawGroup: 'Radio', rawTvgId: 'radio', rawTvgName: 'Radio', rawLogo: null, headers: null
    }]);
    db.prepare(`UPDATE sources SET is_active = 1, stage = 'playable', source_type = 'direct_media', video_codec = NULL, audio_codec = 'aac' WHERE id = ?`).run(audioOnly.sourceId);

    const radioCatalog = await (await fetch(`${baseUrl}/catalog/tv/doc_tv_channels/search=Audio%20Only.json`)).json();
    assert.equal(radioCatalog.metas.length, 0);
    const radioStreams = await (await fetch(`${baseUrl}/stream/tv/docsrc_radio.json`)).json();
    assert.equal(radioStreams.streams.length, 0);

    // 2. Multi-portal VOD mirrors + smart notWebReady (.mp4 web-ready, .mkv notWebReady)
    const store = new VodStore({ cachePath: null });
    const multiMovie = {
      id: 'docvod_p1_10', kind: 'movie', portalId: 'p1', name: 'Dune', year: 2021,
      streamUrl: 'https://fast.example/movie/u/p/10.mp4',
      mirrors: [
        { portalId: 'p1', host: 'fast.example', streamUrl: 'https://fast.example/movie/u/p/10.mp4', ext: 'mp4', kbPerSec: 2048 },
        { portalId: 'p2', host: 'backup.example', streamUrl: 'https://backup.example/movie/u/p/20.mkv', ext: 'mkv', kbPerSec: 512 }
      ]
    };
    const streams = store.movieStreams(multiMovie, { addonName: 'MyAddon' });
    assert.equal(streams.length, 2);
    assert.equal(streams[0].name, 'MyAddon • MP4 • 2.0 MB/s');
    assert.equal(streams[0].behaviorHints, undefined);
    assert.equal(streams[1].name, 'MyAddon • MKV • 512 KB/s');
    assert.equal(streams[1].behaviorHints.notWebReady, true);

    // 3. probePortalHealth accepts valid binary media and rejects 401 & HTML-200
    const mockVod = http.createServer((req, res) => {
      if (req.url === '/ok.mp4') {
        res.writeHead(206, { 'Content-Type': 'video/mp4', 'Content-Range': 'bytes 0-4095/4096' });
        res.end(Buffer.alloc(4096, 0x11));
        return;
      }
      if (req.url === '/unauth.mp4') {
        res.writeHead(401, { 'Content-Type': 'text/html' });
        res.end('Unauthorized');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html><body>Error</body></html>');
    });
    await new Promise((r) => mockVod.listen(0, '127.0.0.1', r));
    const vodBase = `http://127.0.0.1:${mockVod.address().port}`;
    const probeCfg = loadConfig({ DB_PATH: ':memory:', TRUSTED_PRIVATE_CIDRS: '127.0.0.1/32' });
    try {
      const ok = await probePortalHealth({ id: 'a', host: '127.0.0.1' }, [{ streamUrl: `${vodBase}/ok.mp4` }], probeCfg);
      assert.equal(ok.healthy, true);
      assert.ok(ok.kbPerSec > 0);

      const unauth = await probePortalHealth({ id: 'b', host: '127.0.0.1' }, [{ streamUrl: `${vodBase}/unauth.mp4` }], probeCfg);
      assert.equal(unauth.healthy, false);
      assert.match(unauth.reason, /401/);

      const html = await probePortalHealth({ id: 'c', host: '127.0.0.1' }, [{ streamUrl: `${vodBase}/html.mp4` }], probeCfg);
      assert.equal(html.healthy, false);
    } finally {
      mockVod.close();
    }
  });
});
