import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { loadConfig } from '../src/config.js';
import { openDatabase } from '../src/db/database.js';
import { AddonRepository } from '../src/db/repository.js';
import { VodStore } from '../src/vod/vodStore.js';
import { EpgService } from '../src/checker/epgService.js';
import { createApp } from '../src/server/index.js';
import { normalizeMovie, normalizeSeries } from '../src/vod/xtreamVod.js';
import { closePinnedAgent } from '../src/security/ssrf.js';

describe('Built-in Local Xtream Codes API Server (IPTVnator / TiviMate / Kodi)', () => {
  after(async () => {
    await closePinnedAgent();
  });

  it('serves auth, Live TV + Movies + Series categories/lists/info, EPG, and auto-failover playback', async () => {
    const upstream = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1');
      if (u.pathname === '/player_api.php' && u.searchParams.get('action') === 'get_short_epg') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          epg_listings: [
            { title: Buffer.from('Live Football').toString('base64'), start_timestamp: 1700000000, stop_timestamp: 1700003600 }
          ]
        }));
        return;
      }
      if (u.pathname === '/player_api.php' && u.searchParams.get('action') === 'get_series_info') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          episodes: {
            1: [{ id: '9001', episode_num: 1, title: 'Pilot', container_extension: 'mp4', season: 1 }]
          }
        }));
        return;
      }
      if (u.pathname === '/live/u/p/10.m3u8') {
        res.writeHead(404);
        res.end('no hls');
        return;
      }
      if (u.pathname === '/live/u/p/10.ts') {
        res.writeHead(200, { 'Content-Type': 'video/mp2t' });
        res.end(Buffer.alloc(48, 0x47));
        return;
      }
      if (u.pathname === '/movie/u/p/77.mp4') {
        res.writeHead(206, { 'Content-Type': 'video/mp4', 'Content-Range': 'bytes 0-15/16' });
        res.end(Buffer.alloc(16, 0x55));
        return;
      }
      if (u.pathname === '/series/u/p/9001.mp4') {
        res.writeHead(200, { 'Content-Type': 'video/mp4' });
        res.end(Buffer.alloc(24, 0x66));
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
      XTREAM_PREFER_HLS: 'true',
      ENABLE_EPG: 'true',
      ADMIN_TOKEN: 'iptvnator-pass'
    });
    const db = openDatabase(':memory:');
    const repo = new AddonRepository(db, config);

    const [saved] = repo.upsertChannelsAndSourcesBatch([{
      channelId: 'docsrc_sp1', canonicalKey: 'sp1', displayName: 'Sky Sports HD', groupName: 'Sports', logoUrl: 'https://img.example/sky.png',
      url: `${upBase}/live/u/p/10.ts`, originType: 'local_doc', parentSourceId: null, sourceFile: 'tv.txt',
      rawName: 'Sky Sports HD', rawGroup: 'Sports', rawTvgId: 'sp1', rawTvgName: 'Sky Sports', rawLogo: null, headers: null
    }]);
    db.prepare(`UPDATE sources SET is_active = 1, stage = 'playable', source_type = 'direct_media', resolution = '1080p', video_codec = 'h264', audio_codec = 'aac' WHERE id = ?`).run(saved.sourceId);

    const vod = new VodStore({ cachePath: null });
    const portal = { id: 'aabbccddeeff', host: '127.0.0.1', url: `${upBase}/player_api.php?username=u&password=p` };
    vod.portals.set(portal.id, portal);
    vod.movies = [
      normalizeMovie(portal, { stream_id: 77, name: 'Blade Runner 2049', year: '2017', rating: '8.0', container_extension: 'mp4', category_id: '1' }, new Map([['1', 'Sci-Fi']]))
    ];
    vod.series = [
      normalizeSeries(portal, { series_id: 88, name: 'Severance', year: '2022', rating: '8.7', category_id: '2' }, new Map([['2', 'Thriller']]))
    ];

    const app = createApp({ repo, config, vod, epg: new EpgService(config) });
    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;

    try {
      // Wrong password rejected when ADMIN_TOKEN is set
      const badAuth = await (await fetch(`${base}/player_api.php?username=local&password=wrong`)).json();
      assert.equal(badAuth.user_info.auth, 0);

      const authQs = 'username=local&password=iptvnator-pass';

      // Login info
      const login = await (await fetch(`${base}/player_api.php?${authQs}`)).json();
      assert.equal(login.user_info.auth, 1);
      assert.equal(login.user_info.status, 'Active');

      // Live categories & streams + Short EPG + Live playback failover (.m3u8 404 -> .ts 200!)
      const liveCats = await (await fetch(`${base}/player_api.php?${authQs}&action=get_live_categories`)).json();
      assert.equal(liveCats.length, 1);
      assert.equal(liveCats[0].category_name, 'Sports');

      const liveStreams = await (await fetch(`${base}/player_api.php?${authQs}&action=get_live_streams`)).json();
      assert.equal(liveStreams.length, 1);
      assert.equal(liveStreams[0].stream_id, saved.sourceId);

      const epgRes = await (await fetch(`${base}/player_api.php?${authQs}&action=get_short_epg&stream_id=${saved.sourceId}`)).json();
      assert.equal(epgRes.epg_listings.length, 1);
      assert.equal(Buffer.from(epgRes.epg_listings[0].title, 'base64').toString('utf8'), 'Live Football');

      const livePlay = await fetch(`${base}/live/local/iptvnator-pass/${saved.sourceId}.m3u8`);
      assert.equal(livePlay.status, 200);
      assert.equal((await livePlay.arrayBuffer()).byteLength, 48);

      // VOD Movies: categories, list, info, and Range playback
      const vodCats = await (await fetch(`${base}/player_api.php?${authQs}&action=get_vod_categories`)).json();
      assert.equal(vodCats[0].category_name, 'Sci-Fi');

      const vodStreams = await (await fetch(`${base}/player_api.php?${authQs}&action=get_vod_streams`)).json();
      assert.equal(vodStreams.length, 1);
      const vodId = vodStreams[0].stream_id;

      const vodInfo = await (await fetch(`${base}/player_api.php?${authQs}&action=get_vod_info&vod_id=${vodId}`)).json();
      assert.equal(vodInfo.movie_data.name, 'Blade Runner 2049');

      const moviePlay = await fetch(`${base}/movie/local/iptvnator-pass/${vodId}.mp4`, { headers: { Range: 'bytes=0-15' } });
      assert.equal(moviePlay.status, 206);
      assert.equal((await moviePlay.arrayBuffer()).byteLength, 16);

      // String docvod_ movie ID (used by Kodi plugin.video.doc.iptv) also streams via relay
      const docvodId = vod.movies[0].id;
      const kodiMoviePlay = await fetch(`${base}/movie/local/iptvnator-pass/${docvodId}.mp4`, { headers: { Range: 'bytes=0-15' } });
      assert.equal(kodiMoviePlay.status, 206);
      assert.equal((await kodiMoviePlay.arrayBuffer()).byteLength, 16);

      // VOD Series: categories, list, get_series_info, and episode playback
      const seriesList = await (await fetch(`${base}/player_api.php?${authQs}&action=get_series`)).json();
      assert.equal(seriesList.length, 1);
      const sId = seriesList[0].series_id;

      const sInfo = await (await fetch(`${base}/player_api.php?${authQs}&action=get_series_info&series_id=${sId}`)).json();
      assert.equal(sInfo.episodes['1'].length, 1);
      const epId = sInfo.episodes['1'][0].id;

      const epPlay = await fetch(`${base}/series/local/iptvnator-pass/${epId}.mp4`);
      assert.equal(epPlay.status, 200);
      assert.equal((await epPlay.arrayBuffer()).byteLength, 24);

      // /get.php returns clean M3U
      const getPhp = await fetch(`${base}/get.php?${authQs}`);
      assert.equal(getPhp.status, 200);
      assert.match(await getPhp.text(), /^#EXTM3U/);
    } finally {
      server.close();
      upstream.close();
      db.close();
    }
  });
});
