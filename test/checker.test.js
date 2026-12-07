import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { loadConfig } from '../src/config.js';
import { openDatabase } from '../src/db/database.js';
import { AddonRepository } from '../src/db/repository.js';
import { hasMpegTsSync, detectMediaContainer } from '../src/checker/mpegts.js';
import { SourceScanner, computeAdaptiveParseLimit } from '../src/checker/scanner.js';
import { closePinnedAgent } from '../src/security/ssrf.js';
import { killAllPlaybackChildren } from '../src/checker/playbackStage.js';

function generateRealMpegTsSample(outPath) {
  // Generate a tiny 1.5-second 320x240 H.264 + AAC MPEG-TS sample using local ffmpeg
  execFileSync('ffmpeg', [
    '-y',
    '-v', 'error',
    '-f', 'lavfi', '-i', 'testsrc=duration=1.5:size=320x240:rate=15',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.5',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '64k',
    '-f', 'mpegts',
    outPath
  ]);
}

function makeFakeCorruptTsBuffer(packets = 12) {
  // Passes 188-byte 0x47 sync byte test (Stage 3) but contains unparseable garbage for ffprobe/ffmpeg (fails Stage 4)
  const buf = Buffer.alloc(packets * 188, 0xaa);
  for (let i = 0; i < packets; i += 1) {
    buf[i * 188] = 0x47;
    buf[i * 188 + 1] = 0x1f;
    buf[i * 188 + 2] = 0xff;
  }
  return buf;
}

describe('4-stage verification engine, MPEG-TS sync & 500-link scanner stress test', () => {
  let tmpRoot;
  let realTsBuffer;
  let corruptTsBuffer;
  let xtreamPlaylistFetches = 0;
  let server;
  let baseUrl;

  before(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'm3u-checker-test-'));
    const tsFile = path.join(tmpRoot, 'valid.ts');
    generateRealMpegTsSample(tsFile);
    realTsBuffer = await fs.readFile(tsFile);
    corruptTsBuffer = makeFakeCorruptTsBuffer(16);

    server = http.createServer((req, res) => {
      const urlObj = new URL(req.url, 'http://127.0.0.1');
      const p = urlObj.pathname;

      if (p === '/live/valid.ts' || p.startsWith('/bulk/valid/')) {
        res.writeHead(200, { 'Content-Type': 'video/mp2t' });
        res.end(realTsBuffer);
        return;
      }

      if (p === '/live/header-gated.ts') {
        if (req.headers['user-agent'] === 'SecretPlayer/9' && req.headers.referer === 'https://gate.example/') {
          res.writeHead(200, { 'Content-Type': 'video/mp2t' });
          res.end(realTsBuffer);
        } else {
          res.writeHead(403, { 'Content-Type': 'text/plain' });
          res.end('Forbidden');
        }
        return;
      }

      if (p === '/hls/master.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end(`#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=320x240\n/hls/media.m3u8\n`);
        return;
      }

      if (p === '/hls/media.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end(`#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:1\n#EXTINF:1.5,\n/live/valid.ts\n`);
        return;
      }

      if (p === '/hls/dead-segments.m3u8' || p.startsWith('/bulk/deadseg/')) {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end(`#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXT-X-MEDIA-SEQUENCE:1\n#EXTINF:6.0,\n/missing-segment.ts\n`);
        return;
      }

      if (p === '/hls/ssrf-segment.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end(`#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nhttp://169.254.169.254/latest/meta-data\n`);
        return;
      }

      if (p === '/remote/channels.m3u') {
        res.writeHead(200, { 'Content-Type': 'audio/x-mpegurl' });
        res.end(`#EXTM3U\n#EXTINF:-1 tvg-id="remote.1" group-title="Remote",Remote Valid Channel\n${baseUrl}/live/valid.ts?from=remote\n`);
        return;
      }

      if (p === '/live/corrupt.ts' || p.startsWith('/bulk/corrupt/')) {
        res.writeHead(200, { 'Content-Type': 'video/mp2t' });
        res.end(corruptTsBuffer);
        return;
      }

      if (p === '/fake/html200' || p.startsWith('/bulk/html/')) {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<!DOCTYPE html><html><body>Stream Offline</body></html>');
        return;
      }

      if (p === '/fake/single-0x47') {
        const bogus = Buffer.alloc(1024, 0x11);
        bogus[0] = 0x47; // Single 0x47 byte must NOT fool multi-packet MPEG-TS check
        res.writeHead(200, { 'Content-Type': 'video/mp2t' });
        res.end(bogus);
        return;
      }

      if (p === '/remote/get.php') {
        // Extension-less Xtream-style endpoint with a generic Content-Type and a body larger
        // than the 16 KB media sniff limit: must be re-fetched and expanded, not dropped.
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        res.end(
          `#EXTM3U\n${'#'.padEnd(20 * 1024, 'x')}\n` +
          `#EXTINF:-1 tvg-id="remote.octet" group-title="Remote",Remote Octet Channel\n` +
          `${baseUrl}/live/valid.ts?from=octet\n`
        );
        return;
      }

      if (p === '/remote/huge.m3u') {
        // Larger than REMOTE_M3U_MAX_BYTES: only the readable prefix can be expanded.
        res.writeHead(200, { 'Content-Type': 'audio/x-mpegurl' });
        res.end(
          `#EXTM3U\n#EXTINF:-1 group-title="Remote",Huge Partial Channel\n` +
          `${baseUrl}/live/valid.ts?from=huge\n${'#'.padEnd(600 * 1024, 'x')}\n`
        );
        return;
      }

      if (p === '/remote/quota-a.m3u' || p === '/remote/quota-b.m3u') {
        const tag = p.includes('quota-a') ? 'a' : 'b';
        const entries = [1, 2, 3, 4, 5]
          .map((i) => `#EXTINF:-1 tvg-id="quota.${tag}.${i}" group-title="Remote",Quota ${tag.toUpperCase()} ${i}\n${baseUrl}/live/valid.ts?from=${tag}${i}`)
          .join('\n');
        res.writeHead(200, { 'Content-Type': 'audio/x-mpegurl' });
        res.end(`#EXTM3U\n${entries}\n`);
        return;
      }

      if (p === '/remote/fair-a.m3u' || p === '/remote/fair-b.m3u' || p === '/remote/fair-c.m3u') {
        const tag = p.includes('fair-a') ? 'a' : p.includes('fair-b') ? 'b' : 'c';
        const entries = [1, 2, 3, 4, 5]
          .map((i) => `#EXTINF:-1 tvg-id="fair.${tag}.${i}" group-title="Remote",Fair ${tag.toUpperCase()} ${i}\n${baseUrl}/live/valid.ts?from=fair-${tag}-${i}`)
          .join('\n');
        res.writeHead(200, { 'Content-Type': 'audio/x-mpegurl' });
        res.end(`#EXTM3U\n${entries}\n`);
        return;
      }

      if (p === '/remote/partial.m3u') {
        const entries = [1, 2, 3, 4, 5]
          .map((i) => `#EXTINF:-1 tvg-id="partial.${i}" group-title="Remote",Partial ${i}\n${baseUrl}/live/valid.ts?from=partial-${i}`)
          .join('\n');
        res.writeHead(200, { 'Content-Type': 'audio/x-mpegurl' });
        res.end(`#EXTM3U\n${entries}\n`);
        return;
      }

      if (p === '/remote/nested-root.m3u') {
        res.writeHead(200, { 'Content-Type': 'audio/x-mpegurl' });
        res.end(
          `#EXTM3U\n` +
          `#EXTINF:-1 group-title="Remote",Nested A\n${baseUrl}/remote/nested-a.m3u\n` +
          `#EXTINF:-1 group-title="Remote",Nested B\n${baseUrl}/remote/nested-b.m3u\n`
        );
        return;
      }

      if (p === '/remote/nested-a.m3u' || p === '/remote/nested-b.m3u') {
        const tag = p.includes('nested-a') ? 'a' : 'b';
        const entries = [1, 2, 3]
          .map((i) => `#EXTINF:-1 tvg-id="nested.${tag}.${i}" group-title="Remote",Nested ${tag.toUpperCase()} ${i}\n${baseUrl}/missing/nested-${tag}-${i}.ts`)
          .join('\n');
        res.writeHead(200, { 'Content-Type': 'audio/x-mpegurl' });
        res.end(`#EXTM3U\n${entries}\n`);
        return;
      }

      if (p === '/remote/adaptive-a.m3u' || p === '/remote/adaptive-b.m3u') {
        const tag = p.includes('adaptive-a') ? 'a' : 'b';
        const entries = Array.from({ length: 200 }, (_, idx) => {
          const i = idx + 1;
          return `#EXTINF:-1 tvg-id="adaptive.${tag}.${i}" group-title="Remote",Adaptive ${tag.toUpperCase()} ${i}\n${baseUrl}/missing/adaptive-${tag}-${i}.ts`;
        }).join('\n');
        res.writeHead(200, { 'Content-Type': 'audio/x-mpegurl' });
        res.end(`#EXTM3U\n${entries}\n`);
        return;
      }

      if (p === '/xtream/player_api.php') {
        if (urlObj.searchParams.get('username') !== 'test' || urlObj.searchParams.get('password') !== 'secret') {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ user_info: { auth: 0 } }));
          return;
        }
        const action = urlObj.searchParams.get('action');
        if (action === 'get_live_categories') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify([{ category_id: '1', category_name: 'News' }]));
          return;
        }
        if (action === 'get_live_streams') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify([
            { num: 1, name: 'Xtream One', stream_type: 'live', stream_id: 101, stream_icon: 'https://logo.example/one.png', epg_channel_id: 'xtream.one', category_id: '1', direct_source: '' },
            { num: 2, name: 'Xtream Two', stream_type: 'live', stream_id: 102, stream_icon: '', epg_channel_id: '0', category_id: '999', direct_source: '' }
          ]));
          return;
        }
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end('{}');
        return;
      }

      if (p === '/xtream/get.php') {
        xtreamPlaylistFetches += 1;
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end('M3U path should not be used');
        return;
      }

      if (p === '/live/test/secret/101.ts') {
        res.writeHead(200, { 'Content-Type': 'video/mp2t' });
        res.end(realTsBuffer);
        return;
      }

      if (p === '/rate-limited') {
        res.writeHead(429, { 'Content-Type': 'text/plain' });
        res.end('Too Many Requests');
        return;
      }

      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not Found');
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    killAllPlaybackChildren();
    server?.close();
    await closePinnedAgent();
    if (tmpRoot) await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it('rejects single-byte 0x47 false positives and requires 188-byte multi-packet MPEG-TS sync', () => {
    const singleByte = Buffer.alloc(1024, 0x22);
    singleByte[0] = 0x47;
    assert.equal(hasMpegTsSync(singleByte, 3), false);
    assert.equal(detectMediaContainer(singleByte, 'video/mp2t').valid, false);

    assert.equal(hasMpegTsSync(realTsBuffer, 3), true);
    assert.equal(detectMediaContainer(realTsBuffer, 'video/mp2t').container, 'mpegts');
  });

  it('bounds adaptive playlist parsing to roughly twice the fair share', () => {
    assert.equal(computeAdaptiveParseLimit({ maxChannels: 1000, estimatedPlaylists: 1 }), 1000);
    assert.equal(computeAdaptiveParseLimit({ maxChannels: 1000, estimatedPlaylists: 2 }), 1000);
    assert.equal(computeAdaptiveParseLimit({ maxChannels: 1000, estimatedPlaylists: 10 }), 200);
    assert.equal(computeAdaptiveParseLimit({ maxChannels: 1000, estimatedPlaylists: 105 }), 20);
    assert.equal(computeAdaptiveParseLimit({ maxChannels: 1000, estimatedPlaylists: 5000 }), 2);
  });

  it('accurately classifies all 4 stages, forwards custom headers, expands remote M3U, and blocks nested SSRF', async () => {
    const docDir = path.join(tmpRoot, 'doc-stages');
    await fs.mkdir(docDir, { recursive: true });
    await fs.writeFile(
      path.join(docDir, 'mix.m3u'),
      [
        '#EXTM3U',
        `#EXTINF:-1 tvg-id="ts.ok" group-title="Live",Direct TS Valid`,
        `${baseUrl}/live/valid.ts`,
        `#EXTINF:-1 tvg-id="hls.ok" group-title="Live",HLS Master Valid`,
        `${baseUrl}/hls/master.m3u8`,
        `#EXTINF:-1 tvg-id="hdr.ok" group-title="Gated",Header Gated Stream`,
        `#EXTVLCOPT:http-user-agent=SecretPlayer/9`,
        `#EXTVLCOPT:http-referrer=https://gate.example/`,
        `${baseUrl}/live/header-gated.ts`,
        `#EXTINF:-1 group-title="Playlists",Remote IPTV Playlist`,
        `${baseUrl}/remote/channels.m3u`,
        `#EXTINF:-1 group-title="Playlists",Remote Octet Playlist`,
        `${baseUrl}/remote/get.php`,
        `#EXTINF:-1 group-title="Broken",HLS Dead Segments`,
        `${baseUrl}/hls/dead-segments.m3u8`,
        `#EXTINF:-1 group-title="Broken",HLS Nested SSRF`,
        `${baseUrl}/hls/ssrf-segment.m3u8`,
        `#EXTINF:-1 group-title="Broken",Corrupt TS`,
        `${baseUrl}/live/corrupt.ts`,
        `#EXTINF:-1 group-title="Broken",Single 0x47 Bogus`,
        `${baseUrl}/fake/single-0x47`,
        `#EXTINF:-1 group-title="Broken",HTML 200 Fake`,
        `${baseUrl}/fake/html200`,
        `#EXTINF:-1 group-title="Broken",HTTP 404 Dead`,
        `${baseUrl}/does-not-exist.ts`
      ].join('\n')
    );

    const config = loadConfig({
      DOC_DIR: docDir,
      DB_PATH: ':memory:',
      TRUSTED_PRIVATE_CIDRS: '127.0.0.1/32',
      HTTP_CONCURRENCY: '6',
      HTTP_PER_HOST: '4',
      PLAYBACK_CONCURRENCY: '3',
      PLAYBACK_PER_HOST: '2',
      HOST_PROBE_SPACING_MS: '0',
      EXPAND_REMOTE_M3U: 'true'
    });
    const db = openDatabase(':memory:');
    const repo = new AddonRepository(db, config);
    const scanner = new SourceScanner(repo, config);

    const summary = await scanner.runScan({ trigger: 'manual' });
    assert.equal(summary.status, 'committed');
    assert.equal(summary.docSnapshotComplete, true);
    assert.equal(summary.remoteExpansionComplete, true);

    const byUrl = new Map(
      db.prepare(`SELECT * FROM sources`).all().map((s) => [s.url, s])
    );

    // 1. Direct TS -> playable
    const tsRow = byUrl.get(`${baseUrl}/live/valid.ts`);
    assert.equal(tsRow.stage, 'playable');
    assert.equal(tsRow.source_type, 'direct_media');
    assert.equal(tsRow.is_active, 1);
    assert.equal(tsRow.video_codec, 'h264');
    assert.ok(tsRow.playable_verified_at);

    // 2. HLS Master -> playable
    const hlsRow = byUrl.get(`${baseUrl}/hls/master.m3u8`);
    assert.equal(hlsRow.stage, 'playable');
    assert.equal(hlsRow.source_type, 'hls');
    assert.equal(hlsRow.is_active, 1);

    // 3. Header-gated -> playable (custom headers forwarded through DNS-pinned client!)
    const gatedRow = byUrl.get(`${baseUrl}/live/header-gated.ts`);
    assert.equal(gatedRow.stage, 'playable');
    assert.equal(gatedRow.is_active, 1);

    // 4. Remote IPTV playlist -> classified as iptv_playlist, NOT active itself, AND expanded child IS playable!
    const plRow = byUrl.get(`${baseUrl}/remote/channels.m3u`);
    assert.equal(plRow.source_type, 'iptv_playlist');
    assert.equal(plRow.stage, 'valid_playlist');
    assert.equal(plRow.is_active, 0);

    const remoteChild = byUrl.get(`${baseUrl}/live/valid.ts?from=remote`);
    assert.ok(remoteChild, 'Expected remote M3U child channel to be extracted');
    assert.equal(remoteChild.origin_type, 'remote_m3u');
    assert.equal(remoteChild.parent_source_id, plRow.id);
    assert.equal(remoteChild.stage, 'playable');
    assert.equal(remoteChild.is_active, 1);

    // 4b. Extension-less /get.php playlist (>16 KB, generic Content-Type) is expanded too
    const octetParent = byUrl.get(`${baseUrl}/remote/get.php`);
    assert.equal(octetParent.source_type, 'iptv_playlist');
    assert.equal(octetParent.stage, 'valid_playlist');
    assert.equal(octetParent.is_active, 0);

    const octetChild = byUrl.get(`${baseUrl}/live/valid.ts?from=octet`);
    assert.ok(octetChild, 'Expected extension-less playlist child to be extracted');
    assert.equal(octetChild.origin_type, 'remote_m3u');
    assert.equal(octetChild.parent_source_id, octetParent.id);
    assert.equal(octetChild.stage, 'playable');
    assert.equal(octetChild.is_active, 1);

    // 5. HLS with 404 segments -> stops at valid_playlist, NOT active
    const deadSegRow = byUrl.get(`${baseUrl}/hls/dead-segments.m3u8`);
    assert.equal(deadSegRow.stage, 'valid_playlist');
    assert.equal(deadSegRow.source_type, 'hls');
    assert.equal(deadSegRow.is_active, 0);

    // 6. HLS with SSRF metadata segment -> blocked at Stage 3, stops at valid_playlist
    const ssrfSegRow = byUrl.get(`${baseUrl}/hls/ssrf-segment.m3u8`);
    assert.equal(ssrfSegRow.stage, 'valid_playlist');
    assert.match(ssrfSegRow.last_error, /SSRF_BLOCKED_IP/);
    assert.equal(ssrfSegRow.is_active, 0);

    // 7. Corrupt TS -> passes Stage 3 (valid_media), FAILS Stage 4 decode
    const corruptRow = byUrl.get(`${baseUrl}/live/corrupt.ts`);
    assert.equal(corruptRow.stage, 'valid_media');
    assert.equal(corruptRow.is_active, 0);

    // 8. Single 0x47 bogus -> stops at reachable (fails multi-packet Stage 3)
    const bogusRow = byUrl.get(`${baseUrl}/fake/single-0x47`);
    assert.equal(bogusRow.stage, 'reachable');
    assert.equal(bogusRow.is_active, 0);

    // 9. HTML 200 fake & 404 -> dead
    assert.equal(byUrl.get(`${baseUrl}/fake/html200`).stage, 'dead');
    assert.equal(byUrl.get(`${baseUrl}/does-not-exist.ts`).stage, 'dead');

    db.close();
  });

  it('applies a per-playlist quota so one playlist cannot consume the global channel budget', async () => {
    const docDir = path.join(tmpRoot, 'doc-quota');
    await fs.mkdir(docDir, { recursive: true });
    await fs.writeFile(
      path.join(docDir, 'quota.m3u'),
      [
        '#EXTM3U',
        '#EXTINF:-1 group-title="Remote",Quota A Playlist',
        `${baseUrl}/remote/quota-a.m3u`,
        '#EXTINF:-1 group-title="Remote",Quota B Playlist',
        `${baseUrl}/remote/quota-b.m3u`
      ].join('\n')
    );

    const config = loadConfig({
      DOC_DIR: docDir,
      DB_PATH: ':memory:',
      TRUSTED_PRIVATE_CIDRS: '127.0.0.1/32',
      HTTP_CONCURRENCY: '4',
      HTTP_PER_HOST: '4',
      PLAYBACK_CONCURRENCY: '2',
      PLAYBACK_PER_HOST: '2',
      HOST_PROBE_SPACING_MS: '0',
      REMOTE_M3U_MAX_CHANNELS_PER_PLAYLIST: '2'
    });
    const db = openDatabase(':memory:');
    const repo = new AddonRepository(db, config);
    const scanner = new SourceScanner(repo, config);

    const summary = await scanner.runScan({ trigger: 'manual' });
    assert.equal(summary.status, 'committed');

    const parents = db.prepare(`SELECT id FROM sources WHERE source_type = 'iptv_playlist' ORDER BY id`).all();
    assert.equal(parents.length, 2);
    for (const parent of parents) {
      const children = db
        .prepare(`SELECT COUNT(*) AS count FROM sources WHERE origin_type = 'remote_m3u' AND parent_source_id = ?`)
        .get(parent.id).count;
      assert.equal(children, 2, 'each playlist should contribute exactly its own quota');
    }
    db.close();
  });

  it('expands remote playlists round-robin so each gets a share of the global budget', async () => {
    const docDir = path.join(tmpRoot, 'doc-fair');
    await fs.mkdir(docDir, { recursive: true });
    await fs.writeFile(
      path.join(docDir, 'fair.m3u'),
      [
        '#EXTM3U',
        '#EXTINF:-1 group-title="Remote",Fair A Playlist',
        `${baseUrl}/remote/fair-a.m3u`,
        '#EXTINF:-1 group-title="Remote",Fair B Playlist',
        `${baseUrl}/remote/fair-b.m3u`,
        '#EXTINF:-1 group-title="Remote",Fair C Playlist',
        `${baseUrl}/remote/fair-c.m3u`
      ].join('\n')
    );

    const config = loadConfig({
      DOC_DIR: docDir,
      DB_PATH: ':memory:',
      TRUSTED_PRIVATE_CIDRS: '127.0.0.1/32',
      HTTP_CONCURRENCY: '4',
      HTTP_PER_HOST: '4',
      PLAYBACK_CONCURRENCY: '2',
      PLAYBACK_PER_HOST: '2',
      HOST_PROBE_SPACING_MS: '0',
      REMOTE_M3U_MAX_CHANNELS: '6'
    });
    const db = openDatabase(':memory:');
    const repo = new AddonRepository(db, config);
    const scanner = new SourceScanner(repo, config);

    const summary = await scanner.runScan({ trigger: 'manual' });
    assert.equal(summary.status, 'committed');

    const parents = db.prepare(`SELECT id FROM sources WHERE source_type = 'iptv_playlist' ORDER BY id`).all();
    assert.equal(parents.length, 3);
    for (const parent of parents) {
      const children = db
        .prepare(`SELECT COUNT(*) AS count FROM sources WHERE origin_type = 'remote_m3u' AND parent_source_id = ?`)
        .get(parent.id).count;
      assert.equal(children, 2, 'round-robin should give each playlist an equal share');
    }

    const remote = db.prepare(`SELECT COUNT(*) AS count FROM sources WHERE origin_type = 'remote_m3u'`).get().count;
    assert.equal(remote, 6);
    const playable = db
      .prepare(`SELECT COUNT(*) AS count FROM sources WHERE origin_type = 'remote_m3u' AND stage = 'playable'`)
      .get().count;
    assert.equal(playable, 6);

    assert.equal(summary.expansionDiagnostics.budget, 6);
    assert.equal(summary.expansionDiagnostics.playlistsDiscovered, 3);
    assert.equal(summary.expansionDiagnostics.uniqueEntriesDiscovered, 15);
    assert.equal(summary.expansionDiagnostics.entriesSelected, 6);
    assert.equal(summary.expansionDiagnostics.entriesExtracted, 6);
    assert.equal(summary.expansionDiagnostics.notSelected, 9);
    assert.equal(summary.expansionDiagnostics.cappedPlaylists, 3);
    assert.equal(summary.expansionDiagnostics.limitedPlaylistCount, 3);
    assert.equal(summary.expansionDiagnostics.limitedPlaylists.length, 3);
    assert.ok(
      summary.expansionDiagnostics.limitedPlaylists.every(
        (playlist) => playlist.entriesSeen === 5 && playlist.parseCapped && !playlist.truncated
      )
    );
    assert.equal(summary.expansionDiagnostics.complete, false);

    const scanRow = db.prepare(`SELECT expansion_diagnostics FROM scans ORDER BY id DESC LIMIT 1`).get();
    const persisted = JSON.parse(scanRow.expansion_diagnostics);
    assert.equal(persisted.budget, 6);
    assert.equal(persisted.uniqueEntriesDiscovered, 15);
    assert.equal(persisted.entriesExtracted, 6);
    assert.equal(persisted.limitedPlaylists.length, 3);
    db.close();
  });

  it('uses the full global budget with a small playlist set when the ceiling is adaptive', async () => {
    const docDir = path.join(tmpRoot, 'doc-adaptive');
    await fs.mkdir(docDir, { recursive: true });
    await fs.writeFile(
      path.join(docDir, 'adaptive.m3u'),
      [
        '#EXTM3U',
        '#EXTINF:-1 group-title="Remote",Adaptive A Playlist',
        `${baseUrl}/remote/adaptive-a.m3u`,
        '#EXTINF:-1 group-title="Remote",Adaptive B Playlist',
        `${baseUrl}/remote/adaptive-b.m3u`
      ].join('\n')
    );

    const config = loadConfig({
      DOC_DIR: docDir,
      DB_PATH: ':memory:',
      TRUSTED_PRIVATE_CIDRS: '127.0.0.1/32',
      HTTP_CONCURRENCY: '16',
      HTTP_PER_HOST: '16',
      PLAYBACK_CONCURRENCY: '2',
      PLAYBACK_PER_HOST: '2',
      HOST_PROBE_SPACING_MS: '0',
      REMOTE_M3U_MAX_CHANNELS: '300'
    });
    const db = openDatabase(':memory:');
    const repo = new AddonRepository(db, config);
    const scanner = new SourceScanner(repo, config);

    const summary = await scanner.runScan({ trigger: 'manual' });
    assert.equal(summary.status, 'committed');

    const parents = db.prepare(`SELECT id FROM sources WHERE source_type = 'iptv_playlist' ORDER BY id`).all();
    assert.equal(parents.length, 2);
    for (const parent of parents) {
      const children = db
        .prepare(`SELECT COUNT(*) AS count FROM sources WHERE origin_type = 'remote_m3u' AND parent_source_id = ?`)
        .get(parent.id).count;
      assert.equal(children, 150, 'adaptive round-robin should use the full 300-channel budget');
    }

    const total = db.prepare(`SELECT COUNT(*) AS count FROM sources WHERE origin_type = 'remote_m3u'`).get().count;
    assert.equal(total, 300);
    db.close();
  });

  it('expands nested playlists round-robin within the remaining global budget', async () => {
    const docDir = path.join(tmpRoot, 'doc-nested');
    await fs.mkdir(docDir, { recursive: true });
    await fs.writeFile(
      path.join(docDir, 'nested.m3u'),
      [
        '#EXTM3U',
        '#EXTINF:-1 group-title="Remote",Nested Root Playlist',
        `${baseUrl}/remote/nested-root.m3u`
      ].join('\n')
    );

    const config = loadConfig({
      DOC_DIR: docDir,
      DB_PATH: ':memory:',
      TRUSTED_PRIVATE_CIDRS: '127.0.0.1/32',
      HTTP_CONCURRENCY: '8',
      HTTP_PER_HOST: '8',
      PLAYBACK_CONCURRENCY: '2',
      PLAYBACK_PER_HOST: '2',
      HOST_PROBE_SPACING_MS: '0',
      REMOTE_M3U_MAX_CHANNELS: '4'
    });
    const db = openDatabase(':memory:');
    const repo = new AddonRepository(db, config);
    const scanner = new SourceScanner(repo, config);

    const summary = await scanner.runScan({ trigger: 'manual' });
    assert.equal(summary.status, 'committed');
    assert.equal(summary.remoteExpansionComplete, false);

    const playlists = db.prepare(`SELECT id, url FROM sources WHERE source_type = 'iptv_playlist'`).all();
    assert.equal(playlists.length, 3);
    const bySuffix = (suffix) => playlists.find((p) => p.url.endsWith(suffix));
    const root = bySuffix('/remote/nested-root.m3u');
    const nestedA = bySuffix('/remote/nested-a.m3u');
    const nestedB = bySuffix('/remote/nested-b.m3u');
    assert.ok(root && nestedA && nestedB);

    const childCount = (id) =>
      db
        .prepare(`SELECT COUNT(*) AS count FROM sources WHERE origin_type = 'remote_m3u' AND parent_source_id = ?`)
        .get(id).count;
    assert.equal(childCount(root.id), 2);
    assert.equal(childCount(nestedA.id), 1);
    assert.equal(childCount(nestedB.id), 1);

    const remoteTotal = db.prepare(`SELECT COUNT(*) AS count FROM sources WHERE origin_type = 'remote_m3u'`).get().count;
    assert.equal(remoteTotal, 4);
    db.close();
  });

  it('keeps omitted children present when a playlist is only partially expanded', async () => {
    const docDir = path.join(tmpRoot, 'doc-partial');
    await fs.mkdir(docDir, { recursive: true });
    await fs.writeFile(
      path.join(docDir, 'partial.m3u'),
      [
        '#EXTM3U',
        '#EXTINF:-1 group-title="Remote",Partial Playlist',
        `${baseUrl}/remote/partial.m3u`
      ].join('\n')
    );

    const sharedEnv = {
      DOC_DIR: docDir,
      DB_PATH: ':memory:',
      TRUSTED_PRIVATE_CIDRS: '127.0.0.1/32',
      HTTP_CONCURRENCY: '4',
      HTTP_PER_HOST: '4',
      PLAYBACK_CONCURRENCY: '2',
      PLAYBACK_PER_HOST: '2',
      HOST_PROBE_SPACING_MS: '0'
    };
    const db = openDatabase(':memory:');

    const fullConfig = loadConfig({ ...sharedEnv, REMOTE_M3U_MAX_CHANNELS_PER_PLAYLIST: '5' });
    const fullRepo = new AddonRepository(db, fullConfig);
    const fullScanner = new SourceScanner(fullRepo, fullConfig);
    const first = await fullScanner.runScan({ trigger: 'manual' });
    assert.equal(first.status, 'committed');
    assert.equal(
      db.prepare(`SELECT COUNT(*) AS count FROM sources WHERE origin_type = 'remote_m3u'`).get().count,
      5
    );

    const partialConfig = loadConfig({ ...sharedEnv, REMOTE_M3U_MAX_CHANNELS_PER_PLAYLIST: '2' });
    const partialRepo = new AddonRepository(db, partialConfig);
    const partialScanner = new SourceScanner(partialRepo, partialConfig);
    const second = await partialScanner.runScan({ trigger: 'manual' });
    assert.equal(second.status, 'committed');

    const present = db
      .prepare(`SELECT COUNT(*) AS count FROM sources WHERE origin_type = 'remote_m3u' AND present_in_doc = 1`)
      .get().count;
    assert.equal(present, 5, 'partially expanded playlists must not deactivate omitted children');
    db.close();
  });

  it('expands the readable prefix of an oversized remote playlist and marks the expansion incomplete', async () => {
    const docDir = path.join(tmpRoot, 'doc-oversize');
    await fs.mkdir(docDir, { recursive: true });
    await fs.writeFile(
      path.join(docDir, 'oversize.m3u'),
      [
        '#EXTM3U',
        '#EXTINF:-1 group-title="Remote",Oversized Playlist',
        `${baseUrl}/remote/huge.m3u`
      ].join('\n')
    );

    const config = loadConfig({
      DOC_DIR: docDir,
      DB_PATH: ':memory:',
      TRUSTED_PRIVATE_CIDRS: '127.0.0.1/32',
      HTTP_CONCURRENCY: '2',
      HTTP_PER_HOST: '2',
      PLAYBACK_CONCURRENCY: '1',
      PLAYBACK_PER_HOST: '1',
      HOST_PROBE_SPACING_MS: '0'
    });
    const db = openDatabase(':memory:');
    const repo = new AddonRepository(db, config);
    const scanner = new SourceScanner(repo, config);

    const summary = await scanner.runScan({ trigger: 'manual' });
    assert.equal(summary.status, 'committed');
    assert.equal(summary.remoteExpansionComplete, false);

    const parent = db.prepare(`SELECT * FROM sources WHERE url = ?`).get(`${baseUrl}/remote/huge.m3u`);
    assert.equal(parent.source_type, 'iptv_playlist');
    assert.equal(parent.stage, 'valid_playlist');
    assert.match(parent.last_error, /truncated/);

    const child = db.prepare(`SELECT * FROM sources WHERE url = ?`).get(`${baseUrl}/live/valid.ts?from=huge`);
    assert.ok(child, 'readable prefix of the oversized playlist should still be expanded');
    assert.equal(child.origin_type, 'remote_m3u');
    assert.equal(child.stage, 'playable');
    assert.equal(child.is_active, 1);
    db.close();
  });

  it('enumerates Xtream player_api.php live channels when JSON ingestion is enabled', async () => {
    const docDir = path.join(tmpRoot, 'doc-xtream');
    await fs.mkdir(docDir, { recursive: true });
    const playlistUrl = `${baseUrl}/xtream/get.php?username=test&password=secret&type=m3u_plus&output=ts`;
    await fs.writeFile(
      path.join(docDir, 'xtream.m3u'),
      [
        '#EXTM3U',
        '#EXTINF:-1 group-title="Providers",Xtream Portal',
        playlistUrl
      ].join('\n')
    );

    const config = loadConfig({
      DOC_DIR: docDir,
      DB_PATH: ':memory:',
      TRUSTED_PRIVATE_CIDRS: '127.0.0.1/32',
      HTTP_CONCURRENCY: '4',
      HTTP_PER_HOST: '4',
      PLAYBACK_CONCURRENCY: '2',
      PLAYBACK_PER_HOST: '2',
      HOST_PROBE_SPACING_MS: '0',
      XTREAM_JSON_API: 'true',
      REMOTE_M3U_MAX_CHANNELS: '10'
    });
    const db = openDatabase(':memory:');
    const repo = new AddonRepository(db, config);
    const scanner = new SourceScanner(repo, config);

    const summary = await scanner.runScan({ trigger: 'manual' });
    assert.equal(summary.status, 'committed');
    assert.equal(summary.remoteExpansionComplete, true);
    assert.equal(xtreamPlaylistFetches, 0, 'API ingestion should not fetch the M3U playlist');

    const parent = db.prepare(`SELECT * FROM sources WHERE url = ?`).get(playlistUrl);
    assert.ok(parent);
    assert.equal(parent.source_type, 'iptv_playlist');
    assert.equal(parent.stage, 'valid_playlist');
    assert.equal(parent.is_active, 0);

    const one = db.prepare(`SELECT * FROM sources WHERE url = ?`).get(`${baseUrl}/live/test/secret/101.ts`);
    assert.ok(one);
    assert.equal(one.origin_type, 'remote_m3u');
    assert.equal(one.parent_source_id, parent.id);
    assert.equal(one.raw_name, 'Xtream One');
    assert.equal(one.raw_group, 'News');
    assert.equal(one.raw_tvg_id, 'xtream.one');
    assert.equal(one.raw_logo, 'https://logo.example/one.png');
    assert.equal(one.stage, 'playable');
    assert.equal(one.is_active, 1);

    const two = db.prepare(`SELECT * FROM sources WHERE url = ?`).get(`${baseUrl}/live/test/secret/102.ts`);
    assert.ok(two);
    assert.equal(two.raw_name, 'Xtream Two');
    assert.equal(two.raw_group, 'Xtream');
    assert.equal(two.raw_tvg_id, null);
    assert.equal(two.stage, 'dead');
    assert.equal(two.is_active, 0);
    db.close();
  });

  it('processes a 500-link doc file cleanly while keeping event-loop p99 delay bounded', async () => {
    const docDir = path.join(tmpRoot, 'doc-500');
    await fs.mkdir(docDir, { recursive: true });

    const lines = [];
    // 500 distinct links: 12 playable TS, 8 corrupt TS, 80 dead-segment HLS, 150 HTML-200 fakes, 250 404s
    for (let i = 1; i <= 12; i += 1) lines.push(`Live | Valid Channel ${i} | ${baseUrl}/bulk/valid/${i}.ts`);
    for (let i = 1; i <= 8; i += 1) lines.push(`Broken | Corrupt Channel ${i} | ${baseUrl}/bulk/corrupt/${i}.ts`);
    for (let i = 1; i <= 80; i += 1) lines.push(`Broken | DeadSeg HLS ${i} | ${baseUrl}/bulk/deadseg/${i}.m3u8`);
    for (let i = 1; i <= 150; i += 1) lines.push(`Broken | HTML Fake ${i} | ${baseUrl}/bulk/html/${i}`);
    for (let i = 1; i <= 250; i += 1) lines.push(`Broken | Missing ${i} | ${baseUrl}/bulk/missing/${i}.ts`);
    await fs.writeFile(path.join(docDir, 'links500.txt'), lines.join('\n'));

    const config = loadConfig({
      DOC_DIR: docDir,
      DB_PATH: ':memory:',
      TRUSTED_PRIVATE_CIDRS: '127.0.0.1/32',
      HTTP_CONCURRENCY: '12',
      HTTP_PER_HOST: '12',
      PLAYBACK_CONCURRENCY: '3',
      PLAYBACK_PER_HOST: '3',
      HOST_PROBE_SPACING_MS: '0',
      DB_BATCH_SIZE: '35'
    });
    const db = openDatabase(':memory:');
    const repo = new AddonRepository(db, config);
    const scanner = new SourceScanner(repo, config);

    const summary = await scanner.runScan({ trigger: 'manual' });
    assert.equal(summary.status, 'committed');
    assert.equal(summary.counts.tested, 500);
    assert.equal(summary.counts.playableCount, 12);
    assert.equal(summary.counts.mediaCount, 20);      // 12 playable + 8 valid_media (corrupt)
    assert.equal(summary.counts.playlistCount, 100);  // 20 + 80 valid_playlist (deadseg)
    assert.equal(summary.counts.deadCount, 400);      // 150 html + 250 404
    assert.ok(summary.linksPerSec > 0, `Expected positive throughput, got ${summary.linksPerSec}`);
    assert.ok(
      summary.elDelayP99Ms < 200,
      `Event-loop p99 delay too high during 500-link scan: ${summary.elDelayP99Ms}ms`
    );

    console.log(
      `[500-link stress] status=${summary.status} playable=${summary.counts.playableCount}/500 throughput=${summary.linksPerSec} links/s el_p99=${summary.elDelayP99Ms}ms`
    );

    db.close();
  });
});
