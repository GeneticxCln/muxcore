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
import { parseResolutionHeight, detectLabelMismatch } from '../src/checker/diagnostics.js';
import { parseXmltvText } from '../src/checker/xmltvService.js';
import { compareSemver } from '../src/updater.js';
import { captureSourceThumbnail } from '../src/checker/thumbnailService.js';
import { closePinnedAgent } from '../src/security/ssrf.js';

function seedChannel(repo, db, { id, key, name, group, urls, resolution }) {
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
      headers: null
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
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-v24-'));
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
  const repo = new AddonRepository(db, config);
  const dashboardRouter = createDashboardRouter({ repo, scanner: null, config });
  const app = createApp({ repo, config, dashboardRouter });
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn({ base, repo, db, config, tmpDir });
  } finally {
    server.close();
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

describe('v2.4.0 audit regression tests', () => {
  after(async () => {
    await closePinnedAgent();
  });

  it('parses both "1080p" (ffprobe stage output) and "1920x1080" resolution formats', () => {
    assert.equal(parseResolutionHeight('1080p'), 1080);
    assert.equal(parseResolutionHeight('2160p'), 2160);
    assert.equal(parseResolutionHeight('1920x1080'), 1080);
    assert.equal(parseResolutionHeight('1920×1080'), 1080);
    assert.equal(parseResolutionHeight('720'), 720);
    assert.equal(parseResolutionHeight('garbage'), null);
    assert.equal(detectLabelMismatch('Sports 4K', '1080p'), 'Claims 4K · Actual 1080p');
    assert.equal(detectLabelMismatch('Sports 4K', '2160p'), null);
  });

  it('minHeight filter, CSV/JSON exports and label mismatch work with real "1080p" DB values', async () => {
    await withApp({}, async ({ base, repo, db }) => {
      seedChannel(repo, db, { id: 'hd1', key: 'hd1', name: 'Sports 4K', group: 'Sports', urls: ['http://a.test/1.m3u8'], resolution: '1080p' });
      seedChannel(repo, db, { id: 'sd1', key: 'sd1', name: 'Local News', group: 'News', urls: ['http://b.test/1.m3u8'], resolution: '480p' });

      const hd = await (await fetch(`${base}/api/channels?minHeight=1080`)).json();
      assert.equal(hd.total, 1);
      assert.equal(hd.items[0].id, 'hd1');
      assert.equal(hd.items[0].labelMismatch, 'Claims 4K · Actual 1080p');

      const json = await (await fetch(`${base}/api/export/json?minHeight=720&onePerChannel=1`)).json();
      assert.equal(json.total, 1);
      assert.equal(json.channels[0].videoCodec, 'h264');
      assert.equal(json.channels[0].audioCodec, 'aac');
      assert.equal(json.channels[0].sourceType, 'hls');

      const csv = await (await fetch(`${base}/api/export/csv?onePerChannel=1`)).text();
      assert.match(csv, /h264,aac/);
    });
  });

  it('compareSemver ranks a stable release above its own prerelease', () => {
    assert.ok(compareSemver('2.4.0', '2.4.0-rc.1') > 0);
    assert.ok(compareSemver('2.4.0-rc.1', '2.4.0') < 0);
    assert.ok(compareSemver('2.4.1', '2.4.0') > 0);
    assert.equal(compareSemver('2.4.0', '2.4.0'), 0);
  });

  it('XMLTV parser avoids double entity decoding, strips CDATA and accepts single-quoted attributes', () => {
    const now = Date.now();
    const fmt = (ms) => {
      const d = new Date(ms);
      const p = (n) => String(n).padStart(2, '0');
      return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())} +0000`;
    };
    const xml = `<tv>
      <channel id='bbc.one'><display-name><![CDATA[BBC One]]></display-name></channel>
      <programme start='${fmt(now - 600000)}' stop='${fmt(now + 600000)}' channel='bbc.one'>
        <title><![CDATA[News & Weather]]></title>
        <desc>Literal &amp;lt;b&amp;gt; stays escaped</desc>
      </programme>
    </tv>`;
    const progs = parseXmltvText(xml, { nowMs: now });
    assert.ok(progs.length >= 1);
    assert.equal(progs[0].title, 'News & Weather');
    assert.equal(progs[0].description, 'Literal &lt;b&gt; stays escaped');
    assert.equal(progs[0].channelName, 'BBC One');
  });

  it('hasEpg filter matches normalized XMLTV keys and does not false-positive on unmapped tvg-ids', async () => {
    await withApp({}, async ({ base, repo, db }) => {
      seedChannel(repo, db, { id: 'bbc', key: 'bbc', name: 'UK: BBC One HD', group: 'UK', urls: ['http://a.test/bbc.m3u8'], resolution: '1080p' });
      seedChannel(repo, db, { id: 'zzz', key: 'zzz', name: 'Unmapped Channel', group: 'UK', urls: ['http://a.test/zzz.m3u8'], resolution: '1080p' });
      db.prepare(`UPDATE channels SET epg_tvg_id = 'nothing.matches' WHERE id = 'zzz'`).run();

      const src = repo.addXmltvSource({ name: 'Guide', url: 'https://example.com/e.xml' });
      const now = Date.now();
      repo.replaceXmltvPrograms(src.id, [
        { channelKey: 'bbcone', channelName: 'BBC One', title: 'Show', description: '', category: '', startMs: now - 60000, endMs: now + 600000 }
      ]);

      const res = await (await fetch(`${base}/api/channels?hasEpg=1`)).json();
      assert.deepEqual(res.items.map((c) => c.id), ['bbc']);
    });
  });

  it('Xtream endpoints emit no wildcard CORS and reject cross-site browser reads without ADMIN_TOKEN', async () => {
    await withApp({}, async ({ base }) => {
      const same = await fetch(`${base}/get.php?username=local&password=local&type=m3u_plus`);
      assert.equal(same.status, 200);
      assert.equal(same.headers.get('access-control-allow-origin'), null);

      const cross = await fetch(`${base}/get.php?username=local&password=local&type=m3u_plus`, {
        headers: { 'Sec-Fetch-Site': 'cross-site', Origin: 'https://evil.example' }
      });
      assert.equal(cross.status, 403);
    });
  });

  it('rejects newline-injected portal, custom-stream and XMLTV URLs', async () => {
    await withApp({}, async ({ base, tmpDir }) => {
      const post = (route, body) =>
        fetch(`${base}${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

      const portal = await post('/api/portals', {
        url: 'http://host.test/get.php?username=a&password=b&type=m3u\nhttp://evil.test/get.php?username=x&password=y',
        probe: false
      });
      assert.equal(portal.status, 400);

      const src = await post('/api/sources/add', { url: 'http://a.test/x.ts\n#EXTHTTP:{"x":"y"}', probe: false });
      assert.equal(src.status, 400);
      assert.equal(fs.existsSync(path.join(tmpDir, 'doc', 'custom-urls.m3u')), false);

      const epg = await post('/api/epg/sources', { url: 'http://a.test/e.xml\nhttp://b.test/e.xml' });
      assert.equal(epg.status, 400);
    });
  });

  it('rejects an invalid updateRepo and keeps the validated value live', async () => {
    await withApp({}, async ({ base }) => {
      const bad = await fetch(`${base}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ updateRepo: '../../etc/passwd' })
      });
      assert.equal(bad.status, 400);
      const ok = await fetch(`${base}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ updateRepo: 'org/custom-repo' })
      });
      assert.equal(ok.status, 200);
    });
  });

  it('EPG search only returns active channels even when unmapped XMLTV channels match the query', async () => {
    await withApp({}, async ({ base, repo, db }) => {
      seedChannel(repo, db, { id: 'bbc', key: 'bbc', name: 'BBC One', group: 'UK', urls: ['http://a.test/bbc.m3u8'], resolution: '1080p' });
      const src = repo.addXmltvSource({ name: 'Guide', url: 'https://example.com/e.xml' });
      const now = Date.now();
      const progs = [];
      for (let i = 0; i < 200; i += 1) {
        progs.push({ channelKey: `ghost${i}`, channelName: `Ghost ${i}`, title: 'Football Special', description: '', category: '', startMs: now - 60000, endMs: now + 600000 });
      }
      progs.push({ channelKey: 'bbcone', channelName: 'BBC One', title: 'Football Special', description: '', category: '', startMs: now - 60000, endMs: now + 600000 });
      repo.replaceXmltvPrograms(src.id, progs);

      const res = await (await fetch(`${base}/api/epg/search?q=football&limit=5`)).json();
      assert.equal(res.items.length, 1);
      assert.equal(res.items[0].channelId, 'bbc');
    });
  });

  it('hasEpg matches EPG rows whose stored channel_key was never normalized (legacy rows)', async () => {
    await withApp({}, async ({ base, repo, db }) => {
      seedChannel(repo, db, { id: 'bbc', key: 'bbc', name: 'UK: BBC One HD', group: 'UK', urls: ['http://a.test/bbc.m3u8'], resolution: '1080p' });
      seedChannel(repo, db, { id: 'zzz', key: 'zzz', name: 'Unmapped Channel', group: 'UK', urls: ['http://a.test/zzz.m3u8'], resolution: '1080p' });
      db.prepare(`UPDATE channels SET epg_tvg_id = 'nothing.matches' WHERE id = 'zzz'`).run();

      const src = repo.addXmltvSource({ name: 'Legacy Feed', url: 'https://example.com/legacy.xml' });
      const now = Date.now();
      repo.replaceXmltvPrograms(src.id, [
        {
          // Pre-normalization rows stored the raw XMLTV id; hasEpg must still match them
          channelKey: 'UK: BBC One HD',
          channelName: 'BBC One',
          title: 'Legacy Show',
          description: '',
          category: '',
          startMs: now - 60000,
          endMs: now + 600000
        }
      ]);

      const res = await (await fetch(`${base}/api/channels?hasEpg=1`)).json();
      assert.deepEqual(res.items.map((c) => c.id), ['bbc']);
    });
  });

  it('thumbnail capture rejects a playlist payload served as media (no ffmpeg file: URI reach)', async () => {
    const payload =
      '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="file:///etc/passwd"\n#EXTINF:10,\n' + '# pad\n'.repeat(300);
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'video/mp2t' });
      res.end(payload);
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'thumb-guard-'));
    try {
      await assert.rejects(
        captureSourceThumbnail(
          { id: 4242, url: `http://127.0.0.1:${server.address().port}/sample.ts`, headers_json: null },
          { ...loadConfig(), dataDir: tmpDir, allowPrivateHosts: true, httpTimeoutMs: 4000, maxRedirects: 2 },
          { force: true }
        ),
        /playlist instead of media/
      );
      assert.equal(fs.existsSync(path.join(tmpDir, 'thumbs', 'src-4242.jpg')), false);
    } finally {
      await new Promise((r) => server.close(r));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
