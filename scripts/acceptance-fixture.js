import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { startAddonServer } from '../src/index.js';

const REQUIRED_UA = 'StremioAcceptUA/1.0';
const REQUIRED_REFERER = 'https://accept-gate.example/';

async function generateFixtures(fixtureDir) {
  const hls720Dir = path.join(fixtureDir, 'hls720');
  const hls360Dir = path.join(fixtureDir, 'hls360');
  await fs.mkdir(hls720Dir, { recursive: true });
  await fs.mkdir(hls360Dir, { recursive: true });

  // 1. Generate a 10-second 720p HLS fixture (5 x 2s segments)
  execFileSync('ffmpeg', [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'testsrc2=duration=10:size=1280x720:rate=25',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=10',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-pix_fmt', 'yuv420p',
    '-g', '50', '-keyint_min', '50', '-sc_threshold', '0',
    '-c:a', 'aac', '-b:a', '96k',
    '-f', 'hls', '-hls_time', '2', '-hls_list_size', '0',
    '-hls_segment_filename', path.join(hls720Dir, 'seg_%03d.ts'),
    path.join(hls720Dir, 'media.m3u8')
  ]);

  // 2. Generate a 10-second 360p direct MPEG-TS fixture
  execFileSync('ffmpeg', [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'testsrc=duration=10:size=640x360:rate=25',
    '-f', 'lavfi', '-i', 'sine=frequency=660:duration=10',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '64k',
    '-f', 'mpegts',
    path.join(fixtureDir, 'direct_360p.ts')
  ]);

  // 3. Generate a crisp 256x256 square PNG logo for Stremio posterShape="square"
  execFileSync('ffmpeg', [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'smptebars=size=256x256:duration=1',
    '-frames:v', '1',
    path.join(fixtureDir, 'logo.png')
  ]);
}

function makeCorruptTs() {
  const buf = Buffer.alloc(16 * 188, 0xaa);
  for (let i = 0; i < 16; i += 1) {
    buf[i * 188] = 0x47;
    buf[i * 188 + 1] = 0x1f;
    buf[i * 188 + 2] = 0xff;
  }
  return buf;
}

async function startFixtureMediaServer(fixtureDir) {
  const directTs = await fs.readFile(path.join(fixtureDir, 'direct_360p.ts'));
  const hlsMedia = await fs.readFile(path.join(fixtureDir, 'hls720', 'media.m3u8'), 'utf8');
  const logoPng = await fs.readFile(path.join(fixtureDir, 'logo.png'));
  const corruptTs = makeCorruptTs();

  const segments = new Map();
  const segFiles = (await fs.readdir(path.join(fixtureDir, 'hls720'))).filter((f) => f.endsWith('.ts'));
  for (const f of segFiles) {
    segments.set(f, await fs.readFile(path.join(fixtureDir, 'hls720', f)));
  }

  const server = http.createServer((req, res) => {
    const urlObj = new URL(req.url, 'http://127.0.0.1');
    const p = urlObj.pathname;

    // Allow Stremio UI to load channel logos
    res.setHeader('Access-Control-Allow-Origin', '*');

    if (p === '/logo.png') {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(logoPng);
      return;
    }

    if (p === '/hls/master.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      res.end(`#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1800000,RESOLUTION=1280x720\n/hls/media.m3u8\n`);
      return;
    }

    if (p === '/hls/media.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      res.end(hlsMedia);
      return;
    }

    if (p.startsWith('/hls/seg_') && p.endsWith('.ts')) {
      const name = path.basename(p);
      const buf = segments.get(name);
      if (buf) {
        res.writeHead(200, { 'Content-Type': 'video/mp2t' });
        res.end(buf);
        return;
      }
    }

    if (p === '/direct.ts' || p.startsWith('/bulk/ch_')) {
      res.writeHead(200, { 'Content-Type': 'video/mp2t' });
      res.end(directTs);
      return;
    }

    // Header-gated fixture: logs exact client headers so Stremio Desktop behavior is directly observable!
    if (p === '/gated/direct.ts' || p === '/gated/master.m3u8' || p === '/gated/media.m3u8' || p.startsWith('/gated/seg_')) {
      const ua = req.headers['user-agent'] || '';
      const ref = req.headers.referer || '';
      const allowed = ua === REQUIRED_UA && ref === REQUIRED_REFERER;

      console.log(
        `[header-gate] ${allowed ? 'ALLOWED' : 'REJECTED (403)'} ${p} | User-Agent="${ua}" | Referer="${ref}"`
      );

      if (!allowed) {
        res.writeHead(403, { 'Content-Type': 'text/plain' });
        res.end('Forbidden: missing required custom headers');
        return;
      }

      if (p === '/gated/master.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end(`#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1800000,RESOLUTION=1280x720\n/gated/media.m3u8\n`);
        return;
      }
      if (p === '/gated/media.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end(hlsMedia);
        return;
      }
      if (p.startsWith('/gated/seg_')) {
        const buf = segments.get(path.basename(p));
        if (buf) {
          res.writeHead(200, { 'Content-Type': 'video/mp2t' });
          res.end(buf);
          return;
        }
      }
      res.writeHead(200, { 'Content-Type': 'video/mp2t' });
      res.end(directTs);
      return;
    }

    // Broken fixtures to populate the 4-stage funnel
    if (p === '/broken/html200') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<!DOCTYPE html><html><body>Offline</body></html>');
      return;
    }
    if (p === '/broken/corrupt.ts') {
      res.writeHead(200, { 'Content-Type': 'video/mp2t' });
      res.end(corruptTs);
      return;
    }
    if (p === '/broken/deadseg.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      res.end('#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\n/does-not-exist.ts\n');
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not Found');
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return { server, baseUrl: `http://127.0.0.1:${port}` };
}

async function writeAcceptancePlaylist(docDir, mediaBase) {
  const logo = `${mediaBase}/logo.png`;
  const lines = ['#EXTM3U'];

  // 1. Grouped multi-source channel (same tvg-id, 2 distinct mirrors with preserved raw_name)
  lines.push(
    `#EXTINF:-1 tvg-id="accept.grouped" tvg-logo="${logo}" group-title="Acceptance Core",001 Grouped Channel (720p HLS)`,
    `${mediaBase}/hls/master.m3u8`,
    `#EXTINF:-1 tvg-id="accept.grouped" tvg-logo="${logo}" group-title="Acceptance Core",001 Grouped Channel (360p Direct TS Mirror)`,
    `${mediaBase}/direct.ts`
  );

  // 2. Header-gated fixture (tests actual Stremio Desktop proxyHeaders forwarding behavior)
  lines.push(
    `#EXTINF:-1 tvg-id="accept.gated.ts" tvg-logo="${logo}" group-title="Acceptance Core",002 Header-Gated Direct TS (proxyHeaders)`,
    `#EXTVLCOPT:http-user-agent=${REQUIRED_UA}`,
    `#EXTVLCOPT:http-referrer=${REQUIRED_REFERER}`,
    `${mediaBase}/gated/direct.ts`,
    `#EXTINF:-1 tvg-id="accept.gated.hls" tvg-logo="${logo}" group-title="Acceptance Core",002 Header-Gated HLS (proxyHeaders)`,
    `#EXTVLCOPT:http-user-agent=${REQUIRED_UA}`,
    `#EXTVLCOPT:http-referrer=${REQUIRED_REFERER}`,
    `${mediaBase}/gated/master.m3u8`
  );

  // 3. Duplicate display names with distinct tvg-ids (must stay separate)
  lines.push(
    `#EXTINF:-1 tvg-id="accept.dup.east" tvg-logo="${logo}" group-title="Acceptance Core",003 Duplicate Name Feed`,
    `${mediaBase}/bulk/ch_dup_east.ts`,
    `#EXTINF:-1 tvg-id="accept.dup.west" tvg-logo="${logo}" group-title="Acceptance Core",003 Duplicate Name Feed`,
    `${mediaBase}/bulk/ch_dup_west.ts`
  );

  // 4. 110 additional channels across News / Sports / Movies for >100 pagination & multi-page search
  const genres = ['News', 'Sports', 'Movies'];
  for (let i = 1; i <= 110; i += 1) {
    const genre = genres[i % genres.length];
    const num = String(i).padStart(3, '0');
    lines.push(
      `#EXTINF:-1 tvg-id="accept.bulk.${num}" tvg-logo="${logo}" group-title="${genre}",Pagination Channel ${num}`,
      `${mediaBase}/bulk/ch_${num}.ts`
    );
  }

  // 5. Broken entries to verify funnel filtering (must NOT appear in Stremio catalog)
  lines.push(
    `#EXTINF:-1 group-title="Broken",Broken HTML 200`,
    `${mediaBase}/broken/html200`,
    `#EXTINF:-1 group-title="Broken",Broken Corrupt TS`,
    `${mediaBase}/broken/corrupt.ts`,
    `#EXTINF:-1 group-title="Broken",Broken Dead HLS Segments`,
    `${mediaBase}/broken/deadseg.m3u8`,
    `#EXTINF:-1 group-title="Broken",Broken HTTP 404`,
    `${mediaBase}/broken/missing.ts`
  );

  await fs.writeFile(path.join(docDir, 'acceptance.m3u'), lines.join('\n'));
}

async function main() {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'stremio-acceptance-'));
  const fixtureDir = path.join(tmpRoot, 'fixtures');
  const docDir = path.join(tmpRoot, 'doc');
  const dbPath = path.join(tmpRoot, 'acceptance.sqlite');
  await fs.mkdir(fixtureDir, { recursive: true });
  await fs.mkdir(docDir, { recursive: true });

  console.log('[acceptance] Generating local FFmpeg HLS (720p), Direct TS (360p), and logo fixtures...');
  await generateFixtures(fixtureDir);

  const { server: mediaServer, baseUrl: mediaBase } = await startFixtureMediaServer(fixtureDir);
  console.log(`[acceptance] Local fixture media server listening at ${mediaBase}`);

  await writeAcceptancePlaylist(docDir, mediaBase);

  // Register cleanup before startAddonServer's own SIGINT handler, which calls process.exit(0).
  const cleanup = () => {
    mediaServer.close();
    try {
      fsSync.rmSync(tmpRoot, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup of temporary fixtures
    }
  };
  process.once('SIGINT', cleanup);
  process.once('SIGTERM', cleanup);
  process.once('exit', () => {
    mediaServer.close();
    try {
      fsSync.rmSync(tmpRoot, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup of temporary fixtures
    }
  });

  const addonPort = process.env.PORT || '7000';
  startAddonServer({
    ...process.env,
    HOST: '127.0.0.1',
    PORT: addonPort,
    DOC_DIR: docDir,
    DB_PATH: dbPath,
    TRUSTED_PRIVATE_CIDRS: '127.0.0.1/32',
    HTTP_CONCURRENCY: '16',
    HTTP_PER_HOST: '16',
    PLAYBACK_CONCURRENCY: '4',
    PLAYBACK_PER_HOST: '4',
    HOST_PROBE_SPACING_MS: '0',
    SCAN_INTERVAL_MINUTES: '0',
    WATCH_DOC_DIR: 'true'
  });

  console.log('\n====================================================================');
  console.log('Stremio Desktop Acceptance Test Harness Ready');
  console.log('====================================================================');
  console.log(`1. Install in Stremio Desktop : http://127.0.0.1:${addonPort}/manifest.json`);
  console.log(`2. Open Telemetry Dashboard   : http://127.0.0.1:${addonPort}/`);
  console.log(`3. Acceptance doc/ folder     : ${docDir}`);
  console.log('--------------------------------------------------------------------');
  console.log('Checklist to verify in Stremio Desktop:');
  console.log('  [ ] Install manifest cleanly (no CORS/schema errors)');
  console.log('  [ ] Browse Live TV -> scroll past 100 items (115 total active channels)');
  console.log('  [ ] Filter by Genre (Acceptance Core / News / Sports / Movies)');
  console.log('  [ ] Search "Pagination Channel" (check multi-page results)');
  console.log('  [ ] Check "003 Duplicate Name Feed" appears twice as distinct channels');
  console.log('  [ ] Open "001 Grouped Channel" -> verify 2 mirrors (720p HLS & 360p TS) & play both');
  console.log('  [ ] Open "002 Header-Gated ..." -> watch [header-gate] log lines above to see');
  console.log('      whether Stremio Desktop actually forwards User-Agent & Referer!');
  console.log('Press Ctrl+C to stop and clean up temporary fixture files.');
  console.log('====================================================================\n');

}

main().catch((err) => {
  console.error('[acceptance] Failed to start:', err);
  process.exit(1);
});
