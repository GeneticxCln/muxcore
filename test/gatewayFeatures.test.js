import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
import { loadConfig } from '../src/config.js';
import { openDatabase } from '../src/db/database.js';
import { AddonRepository } from '../src/db/repository.js';
import { createDashboardRouter } from '../src/server/dashboardRoutes.js';
import { createApp } from '../src/server/index.js';
import { parseXmltvText, parseXmltvTimestamp } from '../src/checker/xmltvService.js';

describe('Pro Gateway Features (Stream Multiplexing, Live Sessions, QoS, Maintenance, HDHomeRun & XMLTV)', () => {
  it('multiplexes 2 viewers onto 1 upstream connection and exposes live session telemetry + kill API', async () => {
    let upstreamHits = 0;
    let upstreamResRef = null;
    const upstream = http.createServer((_req, res) => {
      upstreamHits += 1;
      upstreamResRef = res;
      res.writeHead(200, { 'Content-Type': 'video/mp2t' });
      res.write(Buffer.alloc(2048, 0x47));
    });
    await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
    const upBase = `http://127.0.0.1:${upstream.address().port}`;

    const config = loadConfig({
      DB_PATH: ':memory:',
      TRUSTED_PRIVATE_CIDRS: '127.0.0.1/32',
      ENABLE_STREAM_RELAY: 'true',
      RELAY_MAX_CONCURRENT: '1',
      RELAY_MULTIPLEX: 'true'
    });
    const db = openDatabase(':memory:');
    const repo = new AddonRepository(db, config);
    const saved = repo.upsertChannelsAndSourcesBatch([
      {
        channelId: 'docsrc_mux1', canonicalKey: 'mux1', displayName: 'Mux Sports HD', groupName: 'Sports', logoUrl: null,
        url: `${upBase}/live.ts`, originType: 'local_doc', parentSourceId: null, sourceFile: 'tv.txt',
        rawName: 'Mux Sports HD', rawGroup: 'Sports', rawTvgId: 'mux1', rawTvgName: 'Mux Sports HD', rawLogo: null, headers: null
      }
    ]);
    db.prepare(`UPDATE sources SET is_active = 1, stage = 'playable', source_type = 'direct_media', resolution = '1080p', video_codec = 'h264', latency_ms = 15 WHERE id = ?`).run(saved[0].sourceId);

    const dashboardRouter = createDashboardRouter({ repo, scanner: null, config });
    const app = createApp({ repo, config, dashboardRouter });
    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;

    try {
      const streamRes = await (await fetch(`${base}/stream/tv/docsrc_mux1.json`)).json();
      const relayEntry = streamRes.streams.find((s) => s.url.includes('/play/'));
      assert.ok(relayEntry, 'Expected a signed /play/ relay URL');
      const playUrl = relayEntry.url;

      const ac1 = new AbortController();
      const ac2 = new AbortController();
      const r1 = await fetch(playUrl, { signal: ac1.signal, headers: { 'User-Agent': 'Stremio/5.0' } });
      assert.equal(r1.status, 200);

      // Even with RELAY_MAX_CONCURRENT=1, a 2nd viewer on the SAME channel attaches via MultiplexHub!
      const r2 = await fetch(playUrl, { signal: ac2.signal, headers: { 'User-Agent': 'Kodi/21.0' } });
      assert.equal(r2.status, 200);
      assert.equal(r2.headers.get('x-relay-multiplexed'), '1');
      assert.equal(upstreamHits, 1, 'Expected 2 viewers to share exactly 1 upstream connection');

      const telemetry = await (await fetch(`${base}/api/relay/sessions`)).json();
      assert.equal(telemetry.activeUpstream, 1);
      assert.equal(telemetry.totalViewers, 2);
      assert.equal(telemetry.multiplexedSaves, 1);
      assert.equal(telemetry.sessions[0].multiplexed, true);

      // Kill session from API
      const killRes = await fetch(`${base}/api/relay/sessions/${encodeURIComponent(telemetry.sessions[0].id)}/kill`, {
        method: 'POST'
      });
      assert.equal(killRes.status, 200);

      upstreamResRef?.end();
      ac1.abort();
      ac2.abort();
      await r1.body?.cancel().catch(() => {});
      await r2.body?.cancel().catch(() => {});
    } finally {
      server.close();
      upstream.close();
      db.close();
    }
  });

  it('ranks mirrors using Runtime QoS telemetry and bypasses muted maintenance hosts', async () => {
    const config = loadConfig({ DB_PATH: ':memory:' });
    const db = openDatabase(':memory:');
    const repo = new AddonRepository(db, config);

    const saved = repo.upsertChannelsAndSourcesBatch([
      {
        channelId: 'docsrc_q1', canonicalKey: 'q1', displayName: 'News 24', groupName: 'News', logoUrl: null,
        url: 'http://flaky.example/stream.ts', originType: 'local_doc', parentSourceId: null, sourceFile: 'tv.txt',
        rawName: 'News 24 Flaky', rawGroup: 'News', rawTvgId: 'q1', rawTvgName: 'News 24', rawLogo: null, headers: null
      },
      {
        channelId: 'docsrc_q1', canonicalKey: 'q1', displayName: 'News 24', groupName: 'News', logoUrl: null,
        url: 'http://solid.example/stream.ts', originType: 'local_doc', parentSourceId: null, sourceFile: 'tv.txt',
        rawName: 'News 24 Solid', rawGroup: 'News', rawTvgId: 'q1', rawTvgName: 'News 24', rawLogo: null, headers: null
      }
    ]);
    // Flaky has better scan latency initially (10ms vs 80ms)
    db.prepare(`UPDATE sources SET is_active = 1, stage = 'playable', resolution = '1080p', video_codec = 'h264', latency_ms = 10 WHERE id = ?`).run(saved[0].sourceId);
    db.prepare(`UPDATE sources SET is_active = 1, stage = 'playable', resolution = '1080p', video_codec = 'h264', latency_ms = 80 WHERE id = ?`).run(saved[1].sourceId);

    // Initially flaky is #1 by latency
    assert.equal(repo.getActiveStreamsForChannel('docsrc_q1')[0].id, saved[0].sourceId);

    // Record real playback failures on flaky and successes on solid -> QoS promotes solid to #1!
    repo.recordPlaybackEvent(saved[0].sourceId, { ok: false, failedOver: true, error: 'HTTP 503' });
    repo.recordPlaybackEvent(saved[0].sourceId, { ok: false, failedOver: true, error: 'HTTP 503' });
    repo.recordPlaybackEvent(saved[1].sourceId, { ok: true, bytes: 102400 });
    repo.recordPlaybackEvent(saved[1].sourceId, { ok: true, bytes: 204800 });

    const ranked = repo.getActiveStreamsForChannel('docsrc_q1');
    assert.equal(ranked[0].id, saved[1].sourceId);

    // Now mute solid.example in Provider Maintenance Mode -> flaky becomes the active candidate
    repo.setHostMuted('solid.example', true, 'Upstream maintenance');
    const afterMute = repo.getActiveStreamsForChannel('docsrc_q1');
    assert.equal(afterMute.length, 1);
    assert.equal(afterMute[0].id, saved[0].sourceId);

    // Restore solid.example -> back to #1
    repo.setHostMuted('solid.example', false);
    assert.equal(repo.getActiveStreamsForChannel('docsrc_q1')[0].id, saved[1].sourceId);

    db.close();
  });

  it('serves HDHomeRun emulation (/discover.json, /lineup.json) and aggregates gzipped XMLTV EPG (/xmltv.php, /api/epg/guide)', async () => {
    const now = Date.now();
    const fmt = (ms) => {
      const d = new Date(ms);
      const p = (n) => String(n).padStart(2, '0');
      return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())} +0000`;
    };
    const sampleXml = `<?xml version="1.0" encoding="UTF-8"?>
<tv>
  <channel id="bbcone.uk"><display-name>BBC One</display-name></channel>
  <programme start="${fmt(now - 600000)}" stop="${fmt(now + 1800000)}" channel="bbcone.uk">
    <title>Evening News Live</title>
    <desc>Top stories from around the world.</desc>
    <category>News</category>
  </programme>
  <programme start="${fmt(now + 1800000)}" stop="${fmt(now + 5400000)}" channel="bbcone.uk">
    <title>Match of the Day</title>
  </programme>
</tv>`;

    // Quick unit check on XMLTV parser
    assert.ok(parseXmltvTimestamp('20261208100000 +0000') > 0);
    assert.ok(parseXmltvText(sampleXml, { nowMs: now }).length >= 2);

    const gzBuf = zlib.gzipSync(Buffer.from(sampleXml, 'utf8'));
    const xmlServer = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/gzip' });
      res.end(gzBuf);
    });
    await new Promise((r) => xmlServer.listen(0, '127.0.0.1', r));
    const xmlUrl = `http://127.0.0.1:${xmlServer.address().port}/guide.xml.gz`;

    const config = loadConfig({
      DB_PATH: ':memory:',
      TRUSTED_PRIVATE_CIDRS: '127.0.0.1/32',
      ENABLE_STREAM_RELAY: 'true'
    });
    const db = openDatabase(':memory:');
    const repo = new AddonRepository(db, config);
    const saved = repo.upsertChannelsAndSourcesBatch([
      {
        channelId: 'docsrc_bbc', canonicalKey: 'bbc', displayName: 'UK: BBC One HD', groupName: 'UK', logoUrl: null,
        url: 'http://example.com/bbc.ts', originType: 'local_doc', parentSourceId: null, sourceFile: 'tv.txt',
        rawName: 'UK: BBC One HD', rawGroup: 'UK', rawTvgId: 'bbcone.uk', rawTvgName: 'BBC One', rawLogo: null, headers: null
      }
    ]);
    db.prepare(`UPDATE sources SET is_active = 1, stage = 'playable', resolution = '1080p', video_codec = 'h264', latency_ms = 25 WHERE id = ?`).run(saved[0].sourceId);

    const dashboardRouter = createDashboardRouter({ repo, scanner: null, config });
    const app = createApp({ repo, config, dashboardRouter });
    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;

    try {
      // 1. HDHomeRun discovery & lineup
      const discover = await (await fetch(`${base}/discover.json`)).json();
      assert.equal(discover.ModelNumber, 'HDHR4-2US');
      assert.match(discover.LineupURL, /\/lineup\.json$/);

      const lineup = await (await fetch(`${base}/lineup.json`)).json();
      assert.equal(lineup.length, 1);
      assert.equal(lineup[0].GuideName, 'UK: BBC One HD');
      assert.match(lineup[0].URL, /\/play\//);

      // 2. Add gzipped XMLTV source, refresh, and query Guide + Channel EPG + /xmltv.php
      const addRes = await fetch(`${base}/api/epg/sources`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'UK XMLTV', url: xmlUrl })
      });
      assert.equal(addRes.status, 201);

      const refRes = await (await fetch(`${base}/api/epg/refresh`, { method: 'POST' })).json();
      assert.equal(refRes.results[0].ok, true);
      assert.ok(refRes.results[0].count >= 2);

      const chEpg = await (await fetch(`${base}/api/channels/docsrc_bbc/epg`)).json();
      assert.equal(chEpg.epg.source, 'xmltv');
      assert.equal(chEpg.epg.now.title, 'Evening News Live');
      assert.equal(chEpg.epg.next.title, 'Match of the Day');

      const xmlOut = await (await fetch(`${base}/xmltv.php`)).text();
      assert.match(xmlOut, /<tv generator-info-name="Doc M3U IPTV">/);
      assert.match(xmlOut, /UK: BBC One HD/);
    } finally {
      server.close();
      xmlServer.close();
      db.close();
    }
  });
});
