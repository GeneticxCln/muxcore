import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { startAddonServer } from '../src/index.js';

const REQUIRED_UA = 'StremioAcceptUA/1.0';
const REQUIRED_REFERER = 'https://accept-gate.example/';
const CI_MODE = process.argv.includes('--ci') || process.env.ACCEPTANCE_CI === '1';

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
  let headerGateAllowed = 0;
  let headerGateRejected = 0;
  let xtreamApiCalls = 0;
  let xtreamPlaylistFetches = 0;
  let xtreamStreamFetches = 0;

  const segments = new Map();
  const segFiles = (await fs.readdir(path.join(fixtureDir, 'hls720'))).filter((f) => f.endsWith('.ts'));
  for (const f of segFiles) {
    segments.set(f, await fs.readFile(path.join(fixtureDir, 'hls720', f)));
  }

  const server = http.createServer((req, res) => {
    const urlObj = new URL(req.url, 'http://127.0.0.1');
    const p = urlObj.pathname;
    const origin = `http://${req.headers.host}`;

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
      if (allowed) headerGateAllowed += 1;
      else headerGateRejected += 1;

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

    // Nested remote IPTV playlists for round-robin expansion coverage
    if (p === '/remote/root.m3u') {
      res.writeHead(200, { 'Content-Type': 'audio/x-mpegurl' });
      res.end(
        `#EXTM3U\n` +
        `#EXTINF:-1 group-title="Remote",Remote Nested A\n${origin}/remote/nested-a.m3u\n` +
        `#EXTINF:-1 group-title="Remote",Remote Nested B\n${origin}/remote/nested-b.m3u\n`
      );
      return;
    }

    if (p === '/remote/nested-a.m3u' || p === '/remote/nested-b.m3u') {
      const tag = p.includes('nested-a') ? 'a' : 'b';
      const label = tag.toUpperCase();
      res.writeHead(200, { 'Content-Type': 'audio/x-mpegurl' });
      res.end(
        `#EXTM3U\n` +
        `#EXTINF:-1 tvg-id="accept.remote.${tag}.hls" group-title="Remote",Remote Nested ${label} 720p\n${origin}/hls/master.m3u8?remote=${tag}-hls\n` +
        `#EXTINF:-1 tvg-id="accept.remote.${tag}.ts" group-title="Remote",Remote Nested ${label} 360p\n${origin}/direct.ts?remote=${tag}-ts\n`
      );
      return;
    }

    // Xtream JSON API fixture: the M3U route must not be used when the API succeeds.
    if (p === '/xtream/player_api.php') {
      xtreamApiCalls += 1;
      if (urlObj.searchParams.get('username') !== 'accept' || urlObj.searchParams.get('password') !== 'secret') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ user_info: { auth: 0 } }));
        return;
      }
      const action = urlObj.searchParams.get('action');
      if (action === 'get_live_categories') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify([{ category_id: '1', category_name: 'Xtream Acceptance' }]));
        return;
      }
      if (action === 'get_live_streams') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify([
          {
            num: 1,
            name: '006 Xtream API One',
            stream_type: 'live',
            stream_id: 601,
            stream_icon: `${origin}/logo.png`,
            epg_channel_id: 'accept.xtream.one',
            category_id: '1',
            direct_source: `${origin}/direct.ts?xtream=one`
          },
          {
            num: 2,
            name: '006 Xtream API Two',
            stream_type: 'live',
            stream_id: 602,
            stream_icon: '',
            epg_channel_id: '0',
            category_id: '1',
            direct_source: ''
          }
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
      res.end('M3U path should not be used when the JSON API succeeds');
      return;
    }

    if (p === '/live/accept/secret/601.ts' || p === '/live/accept/secret/602.ts') {
      xtreamStreamFetches += 1;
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
  return {
    server,
    baseUrl: `http://127.0.0.1:${port}`,
    getHeaderGateStats: () => ({ allowed: headerGateAllowed, rejected: headerGateRejected }),
    getXtreamStats: () => ({
      apiCalls: xtreamApiCalls,
      playlistFetches: xtreamPlaylistFetches,
      streamFetches: xtreamStreamFetches
    })
  };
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

  // 5. Remote IPTV root with two nested playlists (round-robin + nested expansion)
  lines.push(
    `#EXTINF:-1 group-title="Remote",005 Remote Root Playlist (nested)`,
    `${mediaBase}/remote/root.m3u`
  );

  // 6. Credentialed Xtream portal enumerated through player_api.php (get.php must not be fetched)
  lines.push(
    `#EXTINF:-1 group-title="Xtream Acceptance",006 Xtream API Portal`,
    `${mediaBase}/xtream/get.php?username=accept&password=secret&type=m3u_plus&output=ts`
  );

  // 7. Broken entries to verify funnel filtering (must NOT appear in Stremio catalog)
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

const EXPECTED_ACTIVE_CHANNELS = 121;
const EXPECTED_ACTIVE_STREAMS = 122;

async function fetchJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
  return { res, json: await res.json().catch(() => null) };
}

async function waitForManifest(baseUrl, timeoutMs = 90000) {
  const deadline = Date.now() + timeoutMs;
  let lastDescription = '';
  while (Date.now() < deadline) {
    try {
      const { res, json } = await fetchJson(`${baseUrl}/manifest.json`);
      if (res.ok && json?.description) {
        lastDescription = json.description;
        if (
          json.description.includes(`${EXPECTED_ACTIVE_CHANNELS} active channels`) &&
          json.description.includes(`${EXPECTED_ACTIVE_STREAMS} streams`)
        ) {
          return json;
        }
      }
    } catch {
      // Startup scan still in progress; retry.
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(`Timed out waiting for populated manifest (${lastDescription || 'no response'})`);
}

async function runAcceptanceAssertions({ addonPort, getHeaderGateStats, getXtreamStats }) {
  const base = `http://127.0.0.1:${addonPort}`;
  const checks = [];
  const check = (name, pass, detail = '') => {
    checks.push({ name, pass: Boolean(pass), detail });
  };

  try {
    const manifest = await waitForManifest(base);
    const page1 = (await fetchJson(`${base}/catalog/tv/doc_tv_channels.json`)).json;
    const page2 = (await fetchJson(`${base}/catalog/tv/doc_tv_channels/skip=100.json`)).json;
    const search1 = (await fetchJson(`${base}/catalog/tv/doc_tv_channels/search=Pagination%20Channel.json`)).json;
    const search2 = (await fetchJson(`${base}/catalog/tv/doc_tv_channels/search=Pagination%20Channel&skip=100.json`)).json;
    const all = [...(page1?.metas || []), ...(page2?.metas || [])];

    const genreOptions = manifest.catalogs?.[0]?.extra?.find((e) => e.name === 'genre')?.options || [];
    const expectedGenres = ['Acceptance Core', 'Movies', 'News', 'Remote', 'Sports', 'Xtream Acceptance'];

    check('manifest shows 121 active channels', manifest.description.includes(`${EXPECTED_ACTIVE_CHANNELS} active channels`), manifest.description);
    check('manifest shows 122 streams', manifest.description.includes(`${EXPECTED_ACTIVE_STREAMS} streams`), manifest.description);
    check('catalog page 1 has 100 items', page1?.metas?.length === 100, `got ${page1?.metas?.length}`);
    check('catalog page 2 has 21 items', page2?.metas?.length === 21, `got ${page2?.metas?.length}`);
    check('all genres are present', expectedGenres.every((g) => genreOptions.includes(g)), genreOptions.join(', '));
    check('search page 1 has 100 items', search1?.metas?.length === 100, `got ${search1?.metas?.length}`);
    check('search page 2 has 10 items', search2?.metas?.length === 10, `got ${search2?.metas?.length}`);

    const duplicates = all.filter((m) => m.name === '003 Duplicate Name Feed');
    check(
      'duplicate names stay distinct',
      duplicates.length === 2 && new Set(duplicates.map((m) => m.id)).size === 2,
      `got ${duplicates.length}`
    );

    const grouped = all.find((m) => m.name.includes('001 Grouped Channel'));
    const groupedStreams = grouped ? (await fetchJson(`${base}/stream/tv/${grouped.id}.json`)).json : null;
    check('grouped channel has 2 mirrors', groupedStreams?.streams?.length === 2, `got ${groupedStreams?.streams?.length}`);
    check(
      'grouped mirrors are 720p and 360p',
      ['720p', '360p'].every((r) => groupedStreams?.streams?.some((s) => s.name.includes(r))),
      groupedStreams?.streams?.map((s) => s.name).join(' | ')
    );
    const groupedMeta = grouped ? (await fetchJson(`${base}/meta/tv/${grouped.id}.json`)).json : null;
    check('meta reports 2 verified streams', groupedMeta?.meta?.description?.includes('2 verified streams'), groupedMeta?.meta?.description);

    const gated = all.find((m) => m.name.includes('002 Header-Gated'));
    const gatedStreams = gated ? (await fetchJson(`${base}/stream/tv/${gated.id}.json`)).json : null;
    const proxyRequest = gatedStreams?.streams?.[0]?.behaviorHints?.proxyHeaders?.request;
    check(
      'header-gated proxyHeaders are exposed',
      proxyRequest?.['User-Agent'] === REQUIRED_UA && proxyRequest?.Referer === REQUIRED_REFERER,
      proxyRequest ? `${proxyRequest['User-Agent']} | ${proxyRequest.Referer}` : 'missing'
    );

    const remote = all.filter((m) => m.name.includes('Remote Nested'));
    const nestedA = remote.filter((m) => m.name.includes('Nested A'));
    const nestedB = remote.filter((m) => m.name.includes('Nested B'));
    check(
      'nested remote branches both expanded',
      remote.length === 4 && nestedA.length === 2 && nestedB.length === 2,
      remote.map((m) => m.name).join(' | ')
    );
    let remoteStreamsOk = remote.length === 4;
    for (const channel of remote) {
      const streams = (await fetchJson(`${base}/stream/tv/${channel.id}.json`)).json?.streams || [];
      if (streams.length < 1) remoteStreamsOk = false;
    }
    check('nested remote channels have streams', remoteStreamsOk, `remote=${remote.length}`);

    const xtream = all.filter((m) => m.name.includes('Xtream API'));
    let xtreamStreamsOk = xtream.length === 2;
    for (const channel of xtream) {
      const streams = (await fetchJson(`${base}/stream/tv/${channel.id}.json`)).json?.streams || [];
      if (streams.length < 1) xtreamStreamsOk = false;
    }
    check('Xtream API channels are ingested', xtream.length === 2, xtream.map((m) => m.name).join(' | '));
    check('Xtream API channels have streams', xtreamStreamsOk, `xtream=${xtream.length}`);

    const xtreamStats = getXtreamStats();
    check(
      'Xtream JSON API is used without touching get.php',
      xtreamStats.apiCalls > 0 && xtreamStats.playlistFetches === 0,
      `api=${xtreamStats.apiCalls} playlist=${xtreamStats.playlistFetches} streams=${xtreamStats.streamFetches}`
    );

    const status = (await fetchJson(`${base}/api/status`)).json;
    check(
      'Xtream JSON API is enabled by default',
      status?.config?.xtreamJsonApi === true,
      `xtreamJsonApi=${status?.config?.xtreamJsonApi}`
    );
    const topProvider = status?.providerBreakdown?.[0];
    check(
      'dashboard provider breakdown matches the active catalog',
      topProvider?.activeChannels === EXPECTED_ACTIVE_CHANNELS && topProvider?.activeStreams === EXPECTED_ACTIVE_STREAMS,
      topProvider ? `${topProvider.hostname}: ${topProvider.activeChannels}/${topProvider.activeStreams}` : 'missing'
    );

    const latestScan = status?.recentScans?.[0];
    let expansion = null;
    try {
      expansion = latestScan?.expansion_diagnostics ? JSON.parse(latestScan.expansion_diagnostics) : null;
    } catch {
      expansion = null;
    }
    check(
      'scan diagnostics compare unique entries with the expansion budget',
      expansion?.budget === 8 && expansion.uniqueEntriesDiscovered === 8 && expansion.complete === true,
      expansion
        ? `budget=${expansion.budget} seen=${expansion.uniqueEntriesDiscovered} extracted=${expansion.entriesExtracted} complete=${expansion.complete}`
        : 'missing'
    );

    const dashboard = await fetch(`${base}/`, { signal: AbortSignal.timeout(5000) });
    const stremioManifest = await fetch(`${base}/manifest.json`, {
      headers: { Origin: 'https://stremio.example' },
      signal: AbortSignal.timeout(5000)
    });
    check(
      'dashboard has no CORS header',
      dashboard.headers.get('access-control-allow-origin') === null,
      String(dashboard.headers.get('access-control-allow-origin'))
    );
    check(
      'Stremio endpoints allow CORS',
      stremioManifest.headers.get('access-control-allow-origin') === '*',
      String(stremioManifest.headers.get('access-control-allow-origin'))
    );

    const gate = getHeaderGateStats();
    check(
      'header-gated fixtures were allowed',
      gate.allowed > 0 && gate.rejected === 0,
      `allowed=${gate.allowed} rejected=${gate.rejected}`
    );
  } catch (err) {
    check('acceptance run completed', false, err.message);
  }

  const passed = checks.filter((c) => c.pass).length;
  for (const c of checks) {
    console.log(`[acceptance] ${c.pass ? 'PASS' : 'FAIL'} ${c.name}${c.detail ? ` (${c.detail})` : ''}`);
  }
  console.log(`[acceptance] Automated checks: ${passed}/${checks.length} passed`);
  if (passed !== checks.length) {
    console.error('[acceptance] Automated acceptance FAILED');
    process.exitCode = 1;
  } else {
    console.log('[acceptance] Automated acceptance PASSED');
  }
  return passed === checks.length;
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

  const { server: mediaServer, baseUrl: mediaBase, getHeaderGateStats, getXtreamStats } = await startFixtureMediaServer(fixtureDir);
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
  const addonHandle = startAddonServer({
    ...process.env,
    HOST: '127.0.0.1',
    PORT: addonPort,
    DOC_DIR: docDir,
    DATA_DIR: path.join(tmpRoot, 'data'),
    DB_PATH: dbPath,
    MIN_LIVE_HEIGHT: '0',
    ENABLE_STREAM_RELAY: 'false',
    TRUSTED_PRIVATE_CIDRS: '127.0.0.1/32',
    HTTP_CONCURRENCY: '16',
    HTTP_PER_HOST: '10',
    PLAYBACK_CONCURRENCY: '4',
    PLAYBACK_PER_HOST: '3',
    REMOTE_M3U_MAX_CHANNELS: '8',
    HOST_PROBE_SPACING_MS: '0',
    SCAN_INTERVAL_MINUTES: '0',
    WATCH_DOC_DIR: 'true',
    AUTO_REGENERATE_DOC: 'false'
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
  console.log('  [ ] Browse Live TV -> scroll past 100 items (121 total active channels)');
  console.log('  [ ] Filter by Genre (Acceptance Core / News / Sports / Movies / Remote)');
  console.log('  [ ] Search "Pagination Channel" (check multi-page results)');
  console.log('  [ ] Check "003 Duplicate Name Feed" appears twice as distinct channels');
  console.log('  [ ] Open "001 Grouped Channel" -> verify 2 mirrors (720p HLS & 360p TS) & play both');
  console.log('  [ ] Verify "Remote Nested A 720p" and "Remote Nested B 360p" (both nested branches expanded)');
  console.log('  [ ] Open "002 Header-Gated ..." -> watch [header-gate] log lines above to see');
  console.log('      whether Stremio Desktop actually forwards User-Agent & Referer!');
  console.log('Press Ctrl+C to stop and clean up temporary fixture files.');
  console.log('====================================================================\n');

  const assertions = runAcceptanceAssertions({ addonPort, getHeaderGateStats, getXtreamStats });
  if (CI_MODE) {
    assertions
      .then(async (passed) => {
        await addonHandle.shutdown('ci-complete', { exitProcess: false }).catch(() => {});
        cleanup();
        process.exit(passed ? 0 : 1);
      })
      .catch(async (err) => {
        console.error('[acceptance] Automated check error:', err);
        await addonHandle.shutdown('ci-error', { exitProcess: false }).catch(() => {});
        cleanup();
        process.exit(1);
      });
  } else {
    assertions.catch((err) => {
      console.error('[acceptance] Automated check error:', err);
    });
  }
}

main().catch((err) => {
  console.error('[acceptance] Failed to start:', err);
  process.exit(1);
});
