import { describe, it, after } from 'node:test';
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
import { WebRemuxManager } from '../src/server/webRemux.js';
import { XmltvService } from '../src/checker/xmltvService.js';
import { buildWorkingDocFilename } from '../src/docCleaner.js';
import { closePinnedAgent } from '../src/security/ssrf.js';

function seedChannel(repo, db, { id, key, name, group, urls, resolution = '1080p', headers = null }) {
  const saved = repo.upsertChannelsAndSourcesBatch(
    urls.map((url, i) => ({
      channelId: id,
      canonicalKey: key,
      displayName: name,
      groupName: group,
      logoUrl: null,
      url,
      originType: 'local_doc',
      parentSourceId: null,
      sourceFile: 'tv.txt',
      rawName: `${name} M${i + 1}`,
      rawGroup: group,
      rawTvgId: null,
      rawTvgName: null,
      rawLogo: null,
      headers
    }))
  );
  for (const s of saved) {
    db.prepare(
      `UPDATE sources SET is_active = 1, stage = 'playable', resolution = ?, video_codec = 'h264', audio_codec = 'aac', source_type = 'hls' WHERE id = ?`
    ).run(resolution, s.sourceId);
  }
  return saved;
}

async function withApp(configOverrides, fn) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-v242-'));
  const db = openDatabase(path.join(tmpDir, 'test.sqlite'));
  const config = {
    ...loadConfig(),
    dataDir: tmpDir,
    docDir: path.join(tmpDir, 'doc'),
    workingDocDir: path.join(tmpDir, 'working'),
    vodPortalsPath: path.join(tmpDir, 'portals.txt'),
    adminToken: '',
    enableEpg: true,
    ...configOverrides
  };
  fs.mkdirSync(config.docDir, { recursive: true });
  const repo = new AddonRepository(db, config);
  const xmltv = new XmltvService({ repo, config });
  const dashboardRouter = createDashboardRouter({ repo, scanner: null, config, xmltv });
  const app = createApp({ repo, config, dashboardRouter, xmltv });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn({ app, server, base, db, repo, config, xmltv, tmpDir });
  } finally {
    dashboardRouter.cleanup?.();
    await new Promise((resolve) => server.close(resolve));
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

describe('v2.4.2 audit regression tests', () => {
  after(async () => {
    await closePinnedAgent().catch(() => {});
  });

  it('WebRemuxManager registers session before polling and enforces -protocol_whitelist', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remux-test-'));
    const argsLog = path.join(tmpDir, 'ffmpeg-args.txt');
    const fakeFfmpeg = path.join(tmpDir, 'fake-ffmpeg.sh');
    fs.writeFileSync(
      fakeFfmpeg,
      `#!/bin/sh
printf '%s\\n' "$@" > "${argsLog}"
OUT=""
for a in "$@"; do OUT="$a"; done
sleep 0.1
printf '#EXTM3U\\n#EXT-X-VERSION:3\\n#EXTINF:2.0,\\nseg_0000.ts\\n' > "$OUT"
sleep 5
`,
      { mode: 0o755 }
    );

    const mgr = new WebRemuxManager({ config: { ffmpegPath: fakeFfmpeg } });
    try {
      const session = await mgr.ensureSession('42', 'http://127.0.0.1:7000/live/local/pass/42.ts?forceRelay=1');
      assert.ok(fs.existsSync(session.playlistPath));
      const recorded = fs.readFileSync(argsLog, 'utf8').split('\n');
      const wlIdx = recorded.indexOf('-protocol_whitelist');
      assert.ok(wlIdx >= 0, 'expected -protocol_whitelist flag in ffmpeg args');
      assert.equal(recorded[wlIdx + 1], 'http,tcp,crypto,file,pipe');
    } finally {
      mgr.stopAll({ sync: true });
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('streamRelay keeps .ts multiplex hubs separate from .m3u8 playlist requests and strips cross-origin segment auth headers', async () => {
    let segAuthSeen = null;
    let segCustomSeen = null;
    const primaryUpstream = http.createServer((req, res) => {
      if (req.url === '/live/user/pass/101.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end(`#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:2.0,\nhttp://127.0.0.1:${segServer.address().port}/seg0.ts\n`);
        return;
      }
      if (req.url === '/live/user/pass/101.ts') {
        res.writeHead(200, { 'Content-Type': 'video/mp2t' });
        const chunk = Buffer.alloc(188 * 4, 0x47);
        const iv = setInterval(() => {
          if (!res.destroyed && !res.writableEnded) res.write(chunk);
        }, 40);
        res.on('close', () => clearInterval(iv));
        return;
      }
      res.writeHead(404).end('not found');
    });
    const segServer = http.createServer((req, res) => {
      segAuthSeen = req.headers.authorization || null;
      segCustomSeen = req.headers['x-custom-test'] || null;
      res.writeHead(200, { 'Content-Type': 'video/mp2t' });
      res.end(Buffer.alloc(188, 0x47));
    });
    await new Promise((r) => primaryUpstream.listen(0, '127.0.0.1', r));
    await new Promise((r) => segServer.listen(0, '127.0.0.1', r));

    try {
      await withApp(
        {
          enableStreamRelay: true,
          relayMultiplex: true,
          relayProxyHlsSegments: true,
          allowPrivateHosts: true
        },
        async ({ base, repo, db }) => {
          const pPort = primaryUpstream.address().port;
          const saved = seedChannel(repo, db, {
            id: 'ch_mux',
            key: 'ch_mux',
            name: 'Mux Test',
            group: 'Live',
            urls: [`http://127.0.0.1:${pPort}/live/user/pass/101.ts`],
            headers: { Authorization: 'Bearer secret-token', 'X-Custom-Test': 'kept' }
          });
          const sid = saved[0].sourceId;

          // Client A opens continuous .ts stream to establish a multiplex hub
          const controllerA = new AbortController();
          const resA = await fetch(`${base}/live/local/local/${sid}.ts`, { signal: controllerA.signal });
          assert.equal(resA.status, 200);
          assert.match(resA.headers.get('content-type') || '', /video\/mp2t/i);

          // Client B requests .m3u8 for the exact same sourceId while Client A's TS hub is active
          const resB = await fetch(`${base}/live/local/local/${sid}.m3u8`);
          assert.equal(resB.status, 200);
          const m3u8Text = await resB.text();
          assert.ok(m3u8Text.startsWith('#EXTM3U'), 'expected HLS playlist, not multiplexed raw TS bytes');

          // Extract the signed /play/... segment URL pointing to cross-origin segServer (different port)
          const segLine = m3u8Text.split('\n').find((l) => l.includes('/play/'));
          assert.ok(segLine, 'expected rewritten signed segment URL in playlist');
          const segRes = await fetch(segLine.trim());
          assert.equal(segRes.status, 200);
          await segRes.arrayBuffer();
          assert.equal(segAuthSeen, null, 'Authorization header must be stripped for cross-origin HLS segment');
          assert.equal(segCustomSeen, 'kept', 'non-sensitive custom header should remain');

          controllerA.abort();
        }
      );
    } finally {
      await new Promise((r) => primaryUpstream.close(r));
      await new Promise((r) => segServer.close(r));
    }
  });

  it('buildXmltvDocument filters to active channels so late-alphabet channels are not truncated', async () => {
    await withApp({}, async ({ repo, db, xmltv }) => {
      seedChannel(repo, db, {
        id: 'zdf_hd',
        key: 'zdf_hd',
        name: 'ZDF HD',
        group: 'DE',
        urls: ['http://example.com/zdf.m3u8']
      });
      const src = repo.addXmltvSource({ name: 'Big EPG', url: 'https://example.com/epg.xml' });
      const now = Date.now();
      const programs = [];
      // Insert noise programs for unmapped "aaa..." channels plus our active "zdf" channel
      for (let i = 0; i < 120; i += 1) {
        programs.push({
          channelKey: `aaanoise${String(i).padStart(4, '0')}`,
          channelName: `AAA Noise ${i}`,
          title: `Noise Show ${i}`,
          description: '',
          category: '',
          startMs: now - 600000,
          endMs: now + 3600000
        });
      }
      programs.push({
        channelKey: 'zdf',
        channelName: 'ZDF',
        title: 'Heute Journal',
        description: 'Evening News',
        category: 'News',
        startMs: now - 600000,
        endMs: now + 3600000
      });
      repo.replaceXmltvPrograms(src.id, programs);

      // Even if queryGuideWindow were capped at 10 rows, buildXmltvDocument must query only active keys
      repo.queryGuideWindow = () => {
        throw new Error('buildXmltvDocument must not scan full epg_programs via queryGuideWindow');
      };
      const xml = xmltv.buildXmltvDocument();
      assert.match(xml, /<channel id="zdf_hd">/);
      assert.match(xml, /<title>Heute Journal<\/title>/);
      assert.doesNotMatch(xml, /Noise Show/);
    });
  });

  it('PUT /api/settings validates atomically and does not partially mutate config on HTTP 400', async () => {
    await withApp({ minLiveHeight: 720, updateRepo: 'GeneticxCln/stremio-doc-iptv-addon' }, async ({ base, config }) => {
      const res = await fetch(`${base}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ minLiveHeight: 1080, updateRepo: 'invalid repo format' })
      });
      assert.equal(res.status, 400);
      assert.equal(config.minLiveHeight, 720, 'earlier key must NOT be mutated when a later key fails validation');
      assert.equal(config.updateRepo, 'GeneticxCln/stremio-doc-iptv-addon');
    });
  });

  it('getActiveSourcesForExport and getSummaryCounts respect hidden groups and minLiveHeight', async () => {
    await withApp({ minLiveHeight: 720 }, async ({ repo, db }) => {
      seedChannel(repo, db, {
        id: 'ch_hd',
        key: 'ch_hd',
        name: 'HD News',
        group: 'News',
        urls: ['http://example.com/hd.m3u8'],
        resolution: '1080p'
      });
      seedChannel(repo, db, {
        id: 'ch_sd',
        key: 'ch_sd',
        name: 'SD News',
        group: 'News',
        urls: ['http://example.com/sd.m3u8'],
        resolution: '480p'
      });
      seedChannel(repo, db, {
        id: 'ch_hidden',
        key: 'ch_hidden',
        name: 'Hidden Sports',
        group: 'HiddenGroup',
        urls: ['http://example.com/hidden.m3u8'],
        resolution: '1080p'
      });
      repo.setGroupHidden('HiddenGroup', true);

      const exported = repo.getActiveSourcesForExport();
      assert.deepEqual(exported.map((r) => r.channel_id), ['ch_hd']);

      const counts = repo.getSummaryCounts();
      assert.equal(counts.active_channels, 1);
      assert.equal(counts.active_sources, 1);
    });
  });

  it('CSV export neutralizes formula injection without mangling normal numbers', async () => {
    await withApp({}, async ({ base, repo, db }) => {
      seedChannel(repo, db, {
        id: 'ch_csv',
        key: 'ch_csv',
        name: '=HYPERLINK("http://evil.test","Click")',
        group: '+SUM(A1:A2)',
        urls: ['http://example.com/live.m3u8'],
        resolution: '1080p'
      });
      const res = await fetch(`${base}/api/export/csv`);
      assert.equal(res.status, 200);
      const csv = await res.text();
      assert.match(csv, /"'=HYPERLINK\(""http:\/\/evil\.test"",""Click""\)"/);
      assert.match(csv, /'\+SUM\(A1:A2\)/);
    });
  });

  it('scan-to-working rejects dotfiles & README.md on saveInputToDoc and strips leading dots in output names', async () => {
    assert.equal(buildWorkingDocFilename('.hidden.txt', 'm3u'), 'hidden-working.m3u');
    assert.equal(buildWorkingDocFilename('...foo.m3u', 'txt'), 'foo-working.txt');

    await withApp({}, async ({ base, config }) => {
      for (const badName of ['.env.txt', 'README.md']) {
        const res = await fetch(`${base}/api/doc/scan-to-working`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            filename: badName,
            contentText: 'http://example.com/a.m3u8\n',
            saveInputToDoc: true
          })
        });
        assert.equal(res.status, 400, `expected 400 for protected/hidden filename ${badName}`);
        assert.equal(fs.existsSync(path.join(config.docDir, badName)), false);
      }
    });
  });

  it('player_api.php derives port 443 for loopback HTTPS reverse proxy and GET /api/channels supports exact channelId lookup', async () => {
    await withApp({}, async ({ base, repo, db }) => {
      seedChannel(repo, db, {
        id: 'exact_id_42',
        key: 'exact_id_42',
        name: 'News',
        group: 'General',
        urls: ['http://example.com/n1.m3u8']
      });
      seedChannel(repo, db, {
        id: 'other_id_99',
        key: 'other_id_99',
        name: 'News 24',
        group: 'General',
        urls: ['http://example.com/n2.m3u8']
      });

      const chRes = await (await fetch(`${base}/api/channels?channelId=exact_id_42`)).json();
      assert.deepEqual(chRes.items.map((c) => c.id), ['exact_id_42']);

      const xtreamRes = await new Promise((resolve, reject) => {
        const req = http.request(
          {
            host: '127.0.0.1',
            port: new URL(base).port,
            path: '/player_api.php?username=local&password=local',
            headers: { Host: 'iptv.example.com', 'X-Forwarded-Proto': 'https' }
          },
          (res) => {
            let body = '';
            res.setEncoding('utf8');
            res.on('data', (c) => { body += c; });
            res.on('end', () => {
              try { resolve(JSON.parse(body)); } catch (e) { reject(e); }
            });
          }
        );
        req.on('error', reject);
        req.end();
      });
      assert.equal(xtreamRes.server_info.server_protocol, 'https');
      assert.equal(xtreamRes.server_info.port, '443');
      assert.equal(xtreamRes.server_info.https_port, '443');
    });
  });

  it('loadConfig coerces and clamps corrupted data/settings.json overrides', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfg-clamp-'));
    try {
      fs.writeFileSync(
        path.join(tmpDir, 'settings.json'),
        JSON.stringify({
          httpConcurrency: 0,
          minLiveHeight: 999999,
          autoUpdateEnabled: 'false',
          updateRepo: 'not a valid repo',
          groupingMode: 'invalid-mode',
          vodIncludeLanguages: 'EN, fr '
        })
      );
      const cfg = loadConfig({
        DATA_DIR: tmpDir,
        DB_PATH: path.join(tmpDir, 'test.sqlite')
      });
      assert.equal(cfg.httpConcurrency, 1);
      assert.equal(cfg.minLiveHeight, 2160);
      assert.equal(cfg.autoUpdateEnabled, false);
      assert.equal(cfg.updateRepo, 'GeneticxCln/stremio-doc-iptv-addon');
      assert.equal(cfg.groupingMode, 'tvg-id');
      assert.deepEqual(cfg.vodIncludeLanguages, ['en', 'fr']);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
