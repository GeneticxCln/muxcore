import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { loadConfig } from '../src/config.js';
import { openDatabase } from '../src/db/database.js';
import { AddonRepository } from '../src/db/repository.js';
import { createDashboardRouter } from '../src/server/dashboardRoutes.js';
import { createApp } from '../src/server/index.js';
import { WebRemuxManager } from '../src/server/webRemux.js';
import { captureSourceThumbnail } from '../src/checker/thumbnailService.js';
import { closePinnedAgent } from '../src/security/ssrf.js';

function makeValidTsBuffer(packets = 10) {
  const buf = Buffer.alloc(188 * packets, 0x00);
  for (let i = 0; i < packets; i += 1) {
    buf[i * 188] = 0x47;
    buf[i * 188 + 1] = 0x40;
    buf[i * 188 + 2] = 0x00;
    buf[i * 188 + 3] = 0x10;
  }
  return buf;
}

describe('v2.4.3 regression tests', () => {
  after(async () => {
    await closePinnedAgent().catch(() => {});
  });

  it('thumbnail capture rejects TOCTOU non-media payload (detectMediaContainer().valid check)', async () => {
    let reqCount = 0;
    const validTs = makeValidTsBuffer(12);
    const ffconcatPayload = Buffer.from(
      "ffconcat version 1.0\nfile '/etc/passwd'\n" + '# pad line for size\n'.repeat(80),
      'utf8'
    );
    const server = http.createServer((_req, res) => {
      reqCount += 1;
      res.writeHead(200, { 'Content-Type': 'video/mp2t' });
      // Request 1 (probeHttpStages) gets valid MPEG-TS; Request 2 (sample download) gets ffconcat payload
      res.end(reqCount === 1 ? validTs : ffconcatPayload);
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'thumb-toctou-'));
    try {
      await assert.rejects(
        captureSourceThumbnail(
          { id: 9001, url: `http://127.0.0.1:${server.address().port}/stream.ts`, headers_json: null },
          {
            ...loadConfig(),
            dataDir: tmpDir,
            allowPrivateHosts: true,
            httpTimeoutMs: 4000,
            maxRedirects: 2,
            ffmpegPath: '/nonexistent-ffmpeg-must-not-be-invoked'
          },
          { force: true }
        ),
        /unsupported non-media data/
      );
      assert.equal(reqCount, 2);
      assert.equal(fs.existsSync(path.join(tmpDir, 'thumbs', 'src-9001.jpg')), false);
    } finally {
      await new Promise((r) => server.close(r));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('WebRemux loopback ?forceRelay=1 serves signed HLS segments even when enableStreamRelay=false and relayProxyHlsSegments=false', async () => {
    const segBytes = makeValidTsBuffer(8);
    const upstream = http.createServer((req, res) => {
      if (req.url === '/stream.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end('#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:2.0,\nseg0.ts\n');
        return;
      }
      if (req.url === '/seg0.ts') {
        res.writeHead(200, { 'Content-Type': 'video/mp2t' });
        res.end(segBytes);
        return;
      }
      res.writeHead(404).end('not found');
    });
    await new Promise((r) => upstream.listen(0, '127.0.0.1', r));

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remux-hls-off-'));
    const db = openDatabase(path.join(tmpDir, 'test.sqlite'));
    const config = {
      ...loadConfig(),
      dataDir: tmpDir,
      docDir: path.join(tmpDir, 'doc'),
      workingDocDir: path.join(tmpDir, 'working'),
      adminToken: '',
      enableStreamRelay: false,
      relayProxyHlsSegments: false,
      allowPrivateHosts: true
    };
    fs.mkdirSync(config.docDir, { recursive: true });
    const repo = new AddonRepository(db, config);
    const saved = repo.upsertChannelsAndSourcesBatch([
      {
        channelId: 'hls_ch',
        canonicalKey: 'hls_ch',
        displayName: 'HLS Test',
        groupName: 'Live',
        logoUrl: null,
        url: `http://127.0.0.1:${upstream.address().port}/stream.m3u8`,
        originType: 'local_doc',
        parentSourceId: null,
        sourceFile: 'tv.txt',
        rawName: 'HLS Test',
        rawGroup: 'Live',
        rawTvgId: null,
        rawTvgName: null,
        rawLogo: null,
        headers: null
      }
    ]);
    db.prepare(`UPDATE sources SET is_active = 1, stage = 'playable', source_type = 'hls' WHERE id = ?`).run(
      saved[0].sourceId
    );

    const dashboardRouter = createDashboardRouter({ repo, scanner: null, config });
    const app = createApp({ repo, config, dashboardRouter });
    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;

    try {
      // Loopback forceRelay=1 should relay and rewrite HLS segment URLs to loopback-authorized /play/<token>
      const m3u8Res = await fetch(`${base}/live/local/local/${saved[0].sourceId}.ts?forceRelay=1`);
      assert.equal(m3u8Res.status, 200);
      const playlist = await m3u8Res.text();
      const segUrl = playlist.split('\n').find((l) => l.includes('/play/'));
      assert.ok(segUrl, `expected rewritten /play/ segment URL in playlist:\n${playlist}`);

      const segRes = await fetch(segUrl.trim());
      assert.equal(segRes.status, 200);
      const got = Buffer.from(await segRes.arrayBuffer());
      assert.equal(got.length, segBytes.length);

      // Normal /play/ requests with invalid or non-loopback tokens still get 404 relay disabled
      const disabledRes = await fetch(`${base}/play/not-a-valid-token`);
      assert.equal(disabledRes.status, 404);
    } finally {
      dashboardRouter.cleanup?.();
      await new Promise((r) => server.close(r));
      await new Promise((r) => upstream.close(r));
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('WebRemuxManager preserves real FFmpeg stderr and spawn error messages instead of generic stopped error', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remux-err-'));
    const failingFfmpeg = path.join(tmpDir, 'fail-ffmpeg.sh');
    fs.writeFileSync(
      failingFfmpeg,
      '#!/bin/sh\necho "Simulated codec decode failure" >&2\nexit 1\n',
      { mode: 0o755 }
    );

    const mgr1 = new WebRemuxManager({ config: { ffmpegPath: failingFfmpeg } });
    const mgr2 = new WebRemuxManager({ config: { ffmpegPath: '/nonexistent/path/to/ffmpeg-missing' } });
    try {
      await assert.rejects(
        mgr1.ensureSession('1', 'http://127.0.0.1:7000/live/local/local/1.ts?forceRelay=1'),
        /Simulated codec decode failure/
      );
      await assert.rejects(
        mgr2.ensureSession('2', 'http://127.0.0.1:7000/live/local/local/2.ts?forceRelay=1'),
        /Could not spawn/
      );
    } finally {
      mgr1.stopAll({ sync: true });
      mgr2.stopAll({ sync: true });
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('secret-proxy ignores spoofed x-forwarded-host/proto and strips auth headers before proxying', async () => {
    let seenHeaders = null;
    const echoBackend = http.createServer((req, res) => {
      seenHeaders = { ...req.headers };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'ok' }));
    });
    await new Promise((r) => echoBackend.listen(0, '127.0.0.1', r));
    const backendPort = echoBackend.address().port;

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxy-test-'));
    fs.writeFileSync(path.join(tmpDir, 'tunnel-secret'), 'mysecretpath123\n', { mode: 0o600 });

    // Pick a free port for secret-proxy
    const probeSrv = http.createServer();
    await new Promise((r) => probeSrv.listen(0, '127.0.0.1', r));
    const proxyPort = probeSrv.address().port;
    await new Promise((r) => probeSrv.close(r));

    const proxyProc = spawn(process.execPath, ['scripts/secret-proxy.js'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        DATA_DIR: tmpDir,
        PORT: String(backendPort),
        TUNNEL_PROXY_PORT: String(proxyPort)
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });

    try {
      // Wait for proxy to start listening
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('secret-proxy failed to start')), 4000);
        proxyProc.stdout.on('data', (d) => {
          if (d.toString('utf8').toLowerCase().includes('listening')) {
            clearTimeout(timer);
            resolve();
          }
        });
        proxyProc.on('exit', (code) => {
          clearTimeout(timer);
          reject(new Error(`secret-proxy exited early (${code})`));
        });
      });

      const statusCode = await new Promise((resolve, reject) => {
        const req = http.request(
          {
            host: '127.0.0.1',
            port: proxyPort,
            path: '/mysecretpath123/manifest.json',
            headers: {
              Host: 'legit.srv.us',
              'X-Forwarded-Host': 'attacker.evil/steal?x=',
              'X-Forwarded-Proto': 'http',
              'X-Relay-Base': 'http://attacker.evil',
              'X-Admin-Token': 'spoofed-token',
              Authorization: 'Bearer spoofed'
            }
          },
          (res) => {
            res.resume();
            res.on('end', () => resolve(res.statusCode));
          }
        );
        req.on('error', reject);
        req.end();
      });

      assert.equal(statusCode, 200);
      assert.equal(seenHeaders['x-forwarded-host'], 'legit.srv.us');
      assert.equal(seenHeaders['x-forwarded-proto'], 'https');
      assert.equal(seenHeaders['x-forwarded-prefix'], '/mysecretpath123');
      assert.equal(seenHeaders['x-relay-base'], undefined);
      assert.equal(seenHeaders['x-admin-token'], undefined);
      assert.equal(seenHeaders['authorization'], undefined);
    } finally {
      proxyProc.kill('SIGTERM');
      await new Promise((r) => echoBackend.close(r));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('import-vod.js --refresh prunes vod-cache.json cleanly when the last portal is removed', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vod-prune-last-'));
    const portalsPath = path.join(tmpDir, 'portals.txt');
    const cachePath = path.join(tmpDir, 'vod-cache.json');
    fs.writeFileSync(portalsPath, '\n', 'utf8');
    fs.writeFileSync(
      cachePath,
      JSON.stringify({
        version: 1,
        generatedAt: '2026-01-01T00:00:00.000Z',
        portals: [{ id: 'p_old', host: 'old.example', url: 'http://old.example:80/get.php?username=u&password=p' }],
        movies: [
          {
            id: 'docvod_m_1',
            kind: 'movie',
            name: 'Old Movie',
            group: 'Action',
            portalId: 'p_old',
            streamUrl: 'http://old.example:80/movie/u/p/1.mp4',
            mirrors: [{ portalId: 'p_old', streamUrl: 'http://old.example:80/movie/u/p/1.mp4' }]
          }
        ],
        series: []
      }),
      'utf8'
    );

    try {
      const code = await new Promise((resolve, reject) => {
        const child = spawn(process.execPath, ['scripts/import-vod.js', '--refresh'], {
          cwd: process.cwd(),
          env: {
            ...process.env,
            DATA_DIR: tmpDir,
            VOD_PORTALS_PATH: portalsPath,
            VOD_CACHE_PATH: cachePath
          },
          stdio: ['ignore', 'pipe', 'pipe']
        });
        child.on('error', reject);
        child.on('close', resolve);
      });
      assert.equal(code, 0);
      const updated = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
      assert.equal(updated.portals.length, 0);
      assert.equal(updated.movies.length, 0);
      assert.equal(updated.series.length, 0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
