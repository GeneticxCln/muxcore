import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { loadConfig } from '../src/config.js';
import { openDatabase } from '../src/db/database.js';
import { AddonRepository } from '../src/db/repository.js';
import { createApp } from '../src/server/index.js';
import { VodStore } from '../src/vod/vodStore.js';
import { fetchXtreamAccountInfo, normalizeMovie } from '../src/vod/xtreamVod.js';
import { EpgService, buildXtreamHlsSiblingUrl } from '../src/checker/epgService.js';
import { closePinnedAgent } from '../src/security/ssrf.js';

describe('Limitation fixes: Relay, IMDb linking, HLS preference, EPG, Account Info, Language & Quality filters', () => {
  after(async () => {
    await closePinnedAgent();
  });

  it('inspects Xtream user_info for active/expired accounts and connection limits', async () => {
    const server = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1');
      if (u.searchParams.get('username') === 'expired') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ user_info: { auth: 1, status: 'Expired', exp_date: '1600000000', active_cons: '0', max_connections: '1' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ user_info: { auth: 1, status: 'Active', exp_date: '2000000000', active_cons: '1', max_connections: '3' } }));
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const cfg = loadConfig({ DB_PATH: ':memory:', TRUSTED_PRIVATE_CIDRS: '127.0.0.1/32' });
    try {
      const active = await fetchXtreamAccountInfo(`${base}/player_api.php?username=ok&password=p`, cfg);
      assert.equal(active.active, true);
      assert.equal(active.maxConnections, 3);
      assert.equal(active.freeSlots, 2);

      const expired = await fetchXtreamAccountInfo(`${base}/player_api.php?username=expired&password=p`, cfg);
      assert.equal(expired.active, false);
      assert.equal(expired.expired, true);
    } finally {
      server.close();
    }
  });

  it('serves signed stream relay, HLS sibling preference, live EPG, IMDb tt... matching, language filter, and MIN_LIVE_HEIGHT=720', async () => {
    const upstream = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1');
      if (u.pathname === '/player_api.php' && u.searchParams.get('action') === 'get_short_epg') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          epg_listings: [
            { title: Buffer.from('Evening News').toString('base64'), start_timestamp: 1700000000, stop_timestamp: 1700003600 },
            { title: Buffer.from('Sports Tonight').toString('base64'), start_timestamp: 1700003600, stop_timestamp: 1700007200 }
          ]
        }));
        return;
      }
      if (u.pathname === '/live/user/pass/55.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end('#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\nseg1.ts\n');
        return;
      }
      if (u.pathname === '/live/user/pass/seg1.ts') {
        res.writeHead(200, { 'Content-Type': 'video/mp2t' });
        res.end(Buffer.alloc(32, 0x47));
        return;
      }
      if (u.pathname === '/movie/user/pass/99.mp4') {
        res.writeHead(206, { 'Content-Type': 'video/mp4', 'Content-Range': 'bytes 0-15/16' });
        res.end(Buffer.alloc(16, 0x42));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
    const upBase = `http://127.0.0.1:${upstream.address().port}`;

    assert.equal(buildXtreamHlsSiblingUrl(`${upBase}/live/user/pass/55.ts`), `${upBase}/live/user/pass/55.m3u8`);

    const config = loadConfig({
      DB_PATH: ':memory:',
      TRUSTED_PRIVATE_CIDRS: '127.0.0.1/32',
      ENABLE_STREAM_RELAY: 'true',
      XTREAM_PREFER_HLS: 'true',
      ENABLE_EPG: 'true',
      MIN_LIVE_HEIGHT: '720',
      VOD_EXCLUDE_LANGUAGES: 'TR'
    });
    const db = openDatabase(':memory:');
    const repo = new AddonRepository(db, config);

    const saved = repo.upsertChannelsAndSourcesBatch([
      {
        channelId: 'docsrc_hd', canonicalKey: 'hd', displayName: 'HD News', groupName: 'News', logoUrl: null,
        url: `${upBase}/live/user/pass/55.ts`, originType: 'local_doc', parentSourceId: null, sourceFile: 'tv.txt',
        rawName: 'HD News', rawGroup: 'News', rawTvgId: 'hd', rawTvgName: 'HD News', rawLogo: null, headers: null
      },
      {
        channelId: 'docsrc_sd', canonicalKey: 'sd', displayName: 'SD Junk', groupName: 'News', logoUrl: null,
        url: `${upBase}/live/user/pass/56.ts`, originType: 'local_doc', parentSourceId: null, sourceFile: 'tv.txt',
        rawName: 'SD Junk', rawGroup: 'News', rawTvgId: 'sd', rawTvgName: 'SD Junk', rawLogo: null, headers: null
      }
    ]);
    db.prepare(`UPDATE sources SET is_active = 1, stage = 'playable', source_type = 'direct_media', resolution = '1080p', video_codec = 'h264', audio_codec = 'aac' WHERE id = ?`).run(saved[0].sourceId);
    db.prepare(`UPDATE sources SET is_active = 1, stage = 'playable', source_type = 'direct_media', resolution = '480p', video_codec = 'h264', audio_codec = 'aac' WHERE id = ?`).run(saved[1].sourceId);

    const vod = new VodStore({ cachePath: null, excludeLanguages: config.vodExcludeLanguages });
    const portal = { id: 'aabbccddeeff', host: '127.0.0.1', url: `${upBase}/player_api.php?username=user&password=pass` };
    vod.portals.set(portal.id, portal);
    vod.movies = [
      normalizeMovie(portal, { stream_id: 99, name: 'Interstellar', year: '2014', imdb_id: 'tt0816692', container_extension: 'mp4' }, new Map()),
      normalizeMovie(portal, { stream_id: 100, name: 'TR - Turkish Film', year: '2020', container_extension: 'mp4' }, new Map())
    ];

    const app = createApp({ repo, config, vod, epg: new EpgService(config) });
    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;

    try {
      // 1. MIN_LIVE_HEIGHT=720 hides 480p SD Junk
      const tvCat = await (await fetch(`${base}/catalog/tv/doc_tv_channels.json`)).json();
      assert.equal(tvCat.metas.length, 1);
      assert.equal(tvCat.metas[0].name, 'HD News');

      // 2. VOD language filter excluded 'TR - Turkish Film'
      assert.equal(vod.counts().movies, 1);

      // 3. Manifest includes 'tt' prefix for Cinemeta/OpenSubtitles integration
      const manifest = await (await fetch(`${base}/manifest.json`)).json();
      assert.ok(manifest.idPrefixes.includes('tt'));

      // 4. Meta for Live TV includes live EPG Now/Next
      const tvMeta = await (await fetch(`${base}/meta/tv/docsrc_hd.json`)).json();
      assert.match(tvMeta.meta.description, /Now: Evening News/);
      assert.match(tvMeta.meta.description, /Next: Sports Tonight/);

      // 5. Stream for Xtream Live TV emits HLS sibling first, Direct TS second, and signed Relay third
      const tvStreams = await (await fetch(`${base}/stream/tv/docsrc_hd.json`)).json();
      assert.equal(tvStreams.streams.length, 3);
      assert.equal(tvStreams.streams[0].url, `${upBase}/live/user/pass/55.m3u8`);
      assert.equal(tvStreams.streams[1].url, `${upBase}/live/user/pass/55.ts`);
      assert.match(tvStreams.streams[2].url, /\/play\/[^/]+$/);

      // Relayed HLS playlist rewrites relative segment URI into a signed /play/<segToken> URL
      const relayHlsRes = await fetch(tvStreams.streams[2].url);
      assert.equal(relayHlsRes.status, 200);
      const relayHlsText = await relayHlsRes.text();
      const segLine = relayHlsText.split(/\r?\n/).find((l) => l.includes('/play/'));
      assert.ok(segLine, 'HLS playlist should rewrite segment URI through signed /play/ relay');
      assert.equal(relayHlsText.includes('/live/user/pass/seg1.ts'), false, 'Raw upstream segment credentials must not leak in relayed HLS');
      const segRes = await fetch(segLine.trim());
      assert.equal(segRes.status, 200);
      assert.equal((await segRes.arrayBuffer()).byteLength, 32);

      // Forged relay token is rejected with 403
      const forged = await fetch(`${base}/play/forged.badtoken`);
      assert.equal(forged.status, 403);

      // 6. IMDb tt0816692 stream lookup resolves Interstellar + signed VOD relay works with Range
      const imdbStreams = await (await fetch(`${base}/stream/movie/tt0816692.json`)).json();
      assert.equal(imdbStreams.streams.length, 2);
      assert.equal(imdbStreams.streams[0].url, `${upBase}/movie/user/pass/99.mp4`);
      const relayVodRes = await fetch(imdbStreams.streams[1].url, { headers: { Range: 'bytes=0-15' } });
      assert.equal(relayVodRes.status, 206);
      assert.equal((await relayVodRes.arrayBuffer()).byteLength, 16);
    } finally {
      server.close();
      upstream.close();
      db.close();
    }
  });
});
