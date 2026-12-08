import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { loadConfig } from '../src/config.js';
import { openDatabase } from '../src/db/database.js';
import { AddonRepository } from '../src/db/repository.js';
import { createApp } from '../src/server/index.js';
import { createDashboardRouter } from '../src/server/dashboardRoutes.js';
import { requireControlAuth, requireDashboardReadAuth } from '../src/security/controlAuth.js';
import { isIpAllowed, safeHttpRequest, closePinnedAgent } from '../src/security/ssrf.js';
import { readBoundedBody, probeHttpStages } from '../src/checker/httpStages.js';
import { looksLikeTextOrHtml } from '../src/checker/mpegts.js';
import { HostLimiter } from '../src/checker/hostLimiter.js';
import { SourceScanner } from '../src/checker/scanner.js';
import { regenerateDoc } from '../src/docRegenerator.js';
import { parseIptvM3u } from '../src/parsers/m3uParser.js';
import { parseTextContent, parseCsvContent } from '../src/parsers/textParser.js';
import { deduplicateEntries } from '../src/parsers/index.js';
import { groupParsedEntries } from '../src/grouping/channelGrouper.js';
import { episodeId, normalizeMovie, normalizeSeries, parseEpisodeId } from '../src/vod/xtreamVod.js';
import { VodStore } from '../src/vod/vodStore.js';
import { dedupeKey } from '../scripts/import-vod.js';

function invokeMiddleware(middleware, { headers = {}, remoteAddress = '127.0.0.1' } = {}) {
  let statusCode = 200;
  let body = null;
  let nextCalled = false;
  const req = { headers, socket: { remoteAddress } };
  const res = {
    status(code) {
      statusCode = code;
      return this;
    },
    json(payload) {
      body = payload;
      return this;
    }
  };
  middleware(req, res, () => {
    nextCalled = true;
  });
  return { statusCode, body, nextCalled };
}

describe('Audit regression tests', () => {
  after(async () => {
    await closePinnedAgent();
  });

  it('protects dashboard read endpoints from non-loopback access and blocks cross-port localhost origins', () => {
    const noTokenCfg = loadConfig({ DB_PATH: ':memory:', ADMIN_TOKEN: '' });
    const withTokenCfg = loadConfig({ DB_PATH: ':memory:', ADMIN_TOKEN: 'top-secret' });

    const readNoToken = requireDashboardReadAuth(noTokenCfg);
    const readWithToken = requireDashboardReadAuth(withTokenCfg);
    const controlWithToken = requireControlAuth(withTokenCfg);

    // Loopback read allowed
    assert.equal(invokeMiddleware(readNoToken, { remoteAddress: '127.0.0.1' }).nextCalled, true);
    // Non-loopback read without ADMIN_TOKEN -> 403
    const remoteBlocked = invokeMiddleware(readNoToken, { remoteAddress: '192.168.1.50' });
    assert.equal(remoteBlocked.nextCalled, false);
    assert.equal(remoteBlocked.statusCode, 403);

    // Non-loopback read with ADMIN_TOKEN requires token
    const remoteUnauth = invokeMiddleware(readWithToken, { remoteAddress: '192.168.1.50' });
    assert.equal(remoteUnauth.nextCalled, false);
    assert.equal(remoteUnauth.statusCode, 401);

    const remoteAuthed = invokeMiddleware(readWithToken, {
      remoteAddress: '192.168.1.50',
      headers: { 'x-admin-token': 'top-secret' }
    });
    assert.equal(remoteAuthed.nextCalled, true);

    // Cross-port localhost origin blocked even when Sec-Fetch-Site is omitted
    const crossPort = invokeMiddleware(controlWithToken, {
      remoteAddress: '127.0.0.1',
      headers: {
        host: '127.0.0.1:7000',
        origin: 'http://localhost:9999',
        'x-admin-token': 'top-secret'
      }
    });
    assert.equal(crossPort.nextCalled, false);
    assert.equal(crossPort.statusCode, 403);

    // Same-port loopback alias allowed
    const samePortAlias = invokeMiddleware(controlWithToken, {
      remoteAddress: '127.0.0.1',
      headers: {
        host: '127.0.0.1:7000',
        origin: 'http://localhost:7000',
        'x-admin-token': 'top-secret'
      }
    });
    assert.equal(samePortAlias.nextCalled, true);
  });

  it('brackets IPv6 HOST in dashboard HTML manifest URLs', async () => {
    const config = loadConfig({ DB_PATH: ':memory:', HOST: '::1', PORT: '7000' });
    const db = openDatabase(':memory:');
    const repo = new AddonRepository(db, config);
    const dashboardRouter = createDashboardRouter({ repo, scanner: null, config });
    const app = createApp({ repo, config, dashboardRouter });
    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    try {
      const html = await (await fetch(`http://127.0.0.1:${server.address().port}/`)).text();
      assert.match(html, /http:\/\/\[::1\]:7000\/manifest\.json/);
      assert.match(html, /stremio:\/\/\[::1\]:7000\/manifest\.json/);
    } finally {
      server.close();
      db.close();
    }
  });

  it('preserves encoded + and & inside Stremio catalog genre and search parameters', async () => {
    const config = loadConfig({ DB_PATH: ':memory:' });
    const db = openDatabase(':memory:');
    const repo = new AddonRepository(db, config);
    const grouped = groupParsedEntries([
      { url: 'https://a.example/1.ts', rawName: 'Canal+ Sport', rawGroup: 'Action & Adventure', rawTvgId: 'c1' },
      { url: 'https://a.example/2.ts', rawName: 'Late Night', rawGroup: '18+ Movies', rawTvgId: 'c2' },
      { url: 'https://a.example/3.ts', rawName: 'News 100%', rawGroup: 'Canal+', rawTvgId: 'c3' },
      { url: 'https://a.example/4.ts', rawName: 'Other Channel', rawGroup: 'General', rawTvgId: 'c4' }
    ]);
    repo.upsertChannelsAndSourcesBatch(grouped);
    db.prepare(`UPDATE sources SET is_active = 1, stage = 'playable'`).run();

    const app = createApp({ repo, config });
    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
      const ampGenre = await (await fetch(`${base}/catalog/tv/doc_tv_channels/genre=Action%20%26%20Adventure.json`)).json();
      assert.equal(ampGenre.metas.length, 1);
      assert.equal(ampGenre.metas[0].name, 'Canal+ Sport');

      const plusGenre = await (await fetch(`${base}/catalog/tv/doc_tv_channels/genre=18%2B%20Movies.json`)).json();
      assert.equal(plusGenre.metas.length, 1);
      assert.equal(plusGenre.metas[0].name, 'Late Night');

      const canalGenre = await (await fetch(`${base}/catalog/tv/doc_tv_channels/genre=Canal%2B.json`)).json();
      assert.equal(canalGenre.metas.length, 1);
      assert.equal(canalGenre.metas[0].name, 'News 100%');

      const plusSearch = await (await fetch(`${base}/catalog/tv/doc_tv_channels/search=Canal%2B.json`)).json();
      assert.equal(plusSearch.metas.length, 2);

      // SQL LIKE wildcard '%' must match literally, not match all 4 rows
      const pctSearch = await (await fetch(`${base}/catalog/tv/doc_tv_channels/search=100%25.json`)).json();
      assert.equal(pctSearch.metas.length, 1);
      assert.equal(pctSearch.metas[0].name, 'News 100%');

      const underscoreSearch = await (await fetch(`${base}/catalog/tv/doc_tv_channels/search=_.json`)).json();
      assert.equal(underscoreSearch.metas.length, 0);
    } finally {
      server.close();
      db.close();
    }
  });

  it('preserves non-Latin titles in VOD dedupeKey, handles backdrop arrays, Season 0, rating scaling, and underscore episode IDs', () => {
    // Non-Latin titles must not collapse to empty string
    const ar1 = dedupeKey('movie', { id: '1', name: 'فيلم عربي أول', year: 2024 });
    const ar2 = dedupeKey('movie', { id: '2', name: 'فيلم عربي ثاني', year: 2024 });
    assert.notEqual(ar1, ar2);
    const jp1 = dedupeKey('series', { id: '3', name: '進撃の巨人', year: 2013 });
    const jp2 = dedupeKey('series', { id: '4', name: '鬼滅の刃', year: 2013 });
    assert.notEqual(jp1, jp2);
    const ru1 = dedupeKey('movie', { id: '5', name: 'Москва слезам не верит', year: 1980 });
    const ru2 = dedupeKey('movie', { id: '6', name: 'Ирония судьбы', year: 1980 });
    assert.notEqual(ru1, ru2);

    const portal = { id: '0123456789ab', url: 'https://portal.example/player_api.php?username=u&password=p' };
    const show = normalizeSeries(portal, {
      series_id: 'show_42',
      name: 'Backdrop Test',
      rating: '',
      rating_5based: '4.5',
      backdrop_path: ['https://img.example/first.jpg', 'https://img.example/second.jpg']
    });
    assert.equal(show.background, 'https://img.example/first.jpg');
    assert.equal(show.rating, 9);

    const movie = normalizeMovie(portal, {
      stream_id: 7,
      name: 'Five Star Film',
      rating_5based: 4.2
    });
    assert.equal(movie.rating, 8.4);

    // Underscore inside series/episode IDs + overlong extension round-trips cleanly
    const epId = episodeId(portal.id, 'show_42', 'ep_99_part1', 'verylongext');
    assert.deepEqual(parseEpisodeId(epId), {
      portalId: portal.id,
      seriesId: 'show_42',
      episodeId: 'ep_99_part1',
      extension: 'verylong'
    });
    // Legacy underscore format remains parseable
    assert.deepEqual(parseEpisodeId(`docsep_${portal.id}_99_1234_mkv`), {
      portalId: portal.id,
      seriesId: '99',
      episodeId: '1234',
      extension: 'mkv'
    });

    // VodStore honors config.addonName
    const store = new VodStore({ cachePath: null });
    store.portals.set(portal.id, portal);
    store.movies = [movie];
    store.series = [show];
    assert.equal(store.movieStreams(movie, { addonName: 'Custom Addon' })[0].name, 'Custom Addon • MP4');
    assert.equal(store.seriesStreams(epId, { addonName: 'Custom Addon' })[0].name, 'Custom Addon • VERYLONG');
  });

  it('trips circuit breaker when all baseline active sources fail despite newly promoted sources, cascades orphan removal, preserves valid_media grace, and handles ID_PREFIX migration', () => {
    const config = loadConfig({
      DB_PATH: ':memory:',
      CIRCUIT_BREAKER_FAILURE_RATIO: '0.75',
      CIRCUIT_BREAKER_MIN_ACTIVE: '4',
      REMOVED_FROM_DOC_POLICY: 'immediate',
      MAX_CONSECUTIVE_FAILS: '2',
      GRACE_WINDOW_MINUTES: '120'
    });
    const db = openDatabase(':memory:');
    const repo = new AddonRepository(db, config);
    const mk = (i, extra = {}) => ({
      channelId: `docsrc_ch_${i}`,
      canonicalKey: `key_${i}`,
      displayName: `Channel ${i}`,
      groupName: 'News',
      logoUrl: null,
      url: `https://cdn.example/${i}.ts`,
      originType: 'local_doc',
      parentSourceId: null,
      sourceFile: 'doc/a.m3u',
      rawName: `Channel ${i}`,
      rawGroup: 'News',
      rawTvgId: `tvg_${i}`,
      rawTvgName: `Channel ${i}`,
      rawLogo: null,
      headers: null,
      ...extra
    });

    // 1. Circuit breaker must NOT be defeated by newly promoted sources
    const oldSources = repo.upsertChannelsAndSourcesBatch([1, 2, 3, 4].map((i) => mk(i)));
    const s1 = repo.createScan({ totalUrls: 4 });
    repo.recordScanResultsBatch(
      s1,
      oldSources.map((s) => ({ sourceId: s.sourceId, stage: 'playable', sourceType: 'direct_media', latencyMs: 10 })),
      { promotePassing: true }
    );
    repo.finalizeScan(s1, { docSnapshotComplete: true, seenLocalSourceIds: oldSources.map((s) => s.sourceId) });

    const newSources = repo.upsertChannelsAndSourcesBatch([5, 6].map((i) => mk(i)));
    const s2 = repo.createScan({ totalUrls: 6 });
    repo.recordScanResultsBatch(
      s2,
      [
        ...oldSources.map((s) => ({ sourceId: s.sourceId, stage: 'dead', sourceType: 'unknown', error: 'down' })),
        ...newSources.map((s) => ({ sourceId: s.sourceId, stage: 'playable', sourceType: 'direct_media', latencyMs: 10 }))
      ],
      { promotePassing: true }
    );
    const res2 = repo.finalizeScan(s2, {
      docSnapshotComplete: true,
      seenLocalSourceIds: [...oldSources, ...newSources].map((s) => s.sourceId)
    });
    assert.equal(res2.status, 'degraded_preserved');
    assert.equal(res2.circuitTripped, true);

    // 2. Deleting a parent playlist cascades present_in_doc=0 to remote_m3u children & grandchildren
    const [portal] = repo.upsertChannelsAndSourcesBatch([
      mk(100, { url: 'https://portal.example/list.m3u', originType: 'local_doc', parentSourceId: null })
    ]);
    const [nested] = repo.upsertChannelsAndSourcesBatch([
      mk(101, { url: 'https://portal.example/nested.m3u', originType: 'remote_m3u', parentSourceId: portal.sourceId })
    ]);
    const [leaf] = repo.upsertChannelsAndSourcesBatch([
      mk(102, { url: 'https://portal.example/leaf.ts', originType: 'remote_m3u', parentSourceId: nested.sourceId })
    ]);
    db.prepare(`UPDATE sources SET is_active = 1, stage = 'playable' WHERE id = ?`).run(leaf.sourceId);

    const s3 = repo.createScan({ totalUrls: 0 });
    repo.finalizeScan(s3, {
      docSnapshotComplete: true,
      seenLocalSourceIds: oldSources.map((s) => s.sourceId) // portal removed!
    });
    const leafAfter = db.prepare(`SELECT present_in_doc, is_active FROM sources WHERE id = ?`).get(leaf.sourceId);
    assert.equal(leafAfter.present_in_doc, 0);
    assert.equal(leafAfter.is_active, 0);

    // Flattening a remote_m3u source into local_doc clears stale parent_source_id
    repo.upsertChannelsAndSourcesBatch([
      mk(102, { url: 'https://portal.example/leaf.ts', originType: 'local_doc', parentSourceId: null })
    ]);
    const leafFlattened = db.prepare(`SELECT origin_type, parent_source_id FROM sources WHERE id = ?`).get(leaf.sourceId);
    assert.equal(leafFlattened.origin_type, 'local_doc');
    assert.equal(leafFlattened.parent_source_id, null);

    // 3. Changing ID_PREFIX migrates channels cleanly without UNIQUE(canonical_key) crash
    const migrated = repo.upsertChannelsAndSourcesBatch([
      mk(1, { channelId: 'newpfx_ch_1', canonicalKey: 'key_1' })
    ]);
    assert.equal(migrated[0].channelId, 'newpfx_ch_1');
    const migratedSource = db.prepare(`SELECT channel_id FROM sources WHERE url = ?`).get('https://cdn.example/1.ts');
    assert.equal(migratedSource.channel_id, 'newpfx_ch_1');

    // 4. Grace window still applies under MIN_SERVE_STAGE=valid_media (when playable_verified_at is NULL)
    const vmConfig = loadConfig({
      DB_PATH: ':memory:',
      MIN_SERVE_STAGE: 'valid_media',
      MAX_CONSECUTIVE_FAILS: '2',
      GRACE_WINDOW_MINUTES: '120',
      CIRCUIT_BREAKER_MIN_ACTIVE: '10'
    });
    const vmDb = openDatabase(':memory:');
    const vmRepo = new AddonRepository(vmDb, vmConfig);
    const [vmSrc] = vmRepo.upsertChannelsAndSourcesBatch([mk(1)]);
    const t0 = '2026-12-07T10:00:00.000Z';
    const vmS1 = vmRepo.createScan({ startedAt: t0, totalUrls: 1 });
    vmRepo.recordScanResultsBatch(vmS1, [{ sourceId: vmSrc.sourceId, stage: 'valid_media', sourceType: 'direct_media', checkedAt: t0 }]);
    vmRepo.finalizeScan(vmS1, { nowIso: t0, docSnapshotComplete: true, seenLocalSourceIds: [vmSrc.sourceId] });
    assert.equal(vmDb.prepare(`SELECT is_active, playable_verified_at FROM sources WHERE id = ?`).get(vmSrc.sourceId).playable_verified_at, null);

    // 2 consecutive failures within 30 mins (< 120m grace) must stay active
    for (const ts of ['2026-12-07T10:10:00.000Z', '2026-12-07T10:20:00.000Z']) {
      const s = vmRepo.createScan({ startedAt: ts, totalUrls: 1 });
      vmRepo.recordScanResultsBatch(s, [{ sourceId: vmSrc.sourceId, stage: 'dead', sourceType: 'unknown', checkedAt: ts }]);
      vmRepo.finalizeScan(s, { nowIso: ts, docSnapshotComplete: true, seenLocalSourceIds: [vmSrc.sourceId] });
    }
    assert.equal(vmDb.prepare(`SELECT is_active FROM sources WHERE id = ?`).get(vmSrc.sourceId).is_active, 1);

    vmDb.close();
    db.close();
  });

  it('docRegenerator preserves custom headers, per-mirror raw_name, and depth>=2 nested remote streams', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-regen-audit-'));
    const config = loadConfig({
      DOC_DIR: path.join(root, 'doc'),
      DATA_DIR: path.join(root, 'data'),
      DB_PATH: path.join(root, 'test.sqlite')
    });
    fs.mkdirSync(config.docDir, { recursive: true });
    const db = openDatabase(config.dbPath);
    try {
      const now = '2026-12-07T10:00:00.000Z';
      db.prepare(`INSERT INTO channels (id, canonical_key, display_name, group_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`).run(
        'ch1', 'k1', 'CNN Primary', 'News', now, now
      );
      db.prepare(`INSERT INTO channels (id, canonical_key, display_name, group_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`).run(
        'ch_nested', 'k_nested', 'Nested Live', 'Remote', now, now
      );
      const rootPl = db.prepare(`
        INSERT INTO sources (channel_id, url, origin_type, raw_name, source_type, stage, is_active, present_in_doc, created_at, updated_at)
        VALUES ('ch1', 'https://root.example/root.m3u', 'local_doc', 'Root', 'iptv_playlist', 'valid_playlist', 0, 1, ?, ?) RETURNING id
      `).get(now, now).id;
      const midPl = db.prepare(`
        INSERT INTO sources (channel_id, url, origin_type, parent_source_id, raw_name, source_type, stage, is_active, present_in_doc, created_at, updated_at)
        VALUES ('ch1', 'https://root.example/mid.m3u', 'remote_m3u', ?, 'Mid', 'iptv_playlist', 'valid_playlist', 0, 1, ?, ?) RETURNING id
      `).get(rootPl, now, now).id;
      // Depth-2 child stream
      db.prepare(`
        INSERT INTO sources (channel_id, url, origin_type, parent_source_id, raw_name, raw_group, source_type, stage, is_active, present_in_doc, created_at, updated_at)
        VALUES ('ch_nested', 'https://cdn.example/nested-leaf.ts', 'remote_m3u', ?, 'Nested Leaf HD', 'Remote', 'direct_media', 'playable', 1, 1, ?, ?)
      `).run(midPl, now, now);
      // Two grouped mirrors with distinct raw_name and custom headers
      db.prepare(`
        INSERT INTO sources (channel_id, url, origin_type, raw_name, raw_group, headers_json, source_type, stage, is_active, present_in_doc, created_at, updated_at)
        VALUES ('ch1', 'https://cdn.example/cnn-1080.ts', 'local_doc', 'CNN 1080p Main', 'News', ?, 'direct_media', 'playable', 1, 1, ?, ?)
      `).run(JSON.stringify({ 'User-Agent': 'MyUA/1', Referer: 'https://ref.example/', 'X-Token': 'abc' }), now, now);
      db.prepare(`
        INSERT INTO sources (channel_id, url, origin_type, raw_name, raw_group, source_type, stage, is_active, present_in_doc, created_at, updated_at)
        VALUES ('ch1', 'https://cdn.example/cnn-720.ts', 'local_doc', 'CNN 720p Backup', 'News', 'direct_media', 'playable', 1, 1, ?, ?)
      `).run(now, now);

      db.prepare(`INSERT INTO scans (trigger, started_at, finished_at, status, doc_snapshot_complete) VALUES ('manual', ?, ?, 'committed', 1)`).run(now, now);

      const summary = regenerateDoc({ db, config });
      assert.equal(summary.streamUrls, 3);
      const parsed = parseIptvM3u(fs.readFileSync(path.join(config.docDir, 'tv.txt'), 'utf8'));
      const byUrl = new Map(parsed.map((e) => [e.url, e]));

      assert.ok(byUrl.has('https://cdn.example/nested-leaf.ts'), 'depth-2 stream must be exported');
      assert.equal(byUrl.get('https://cdn.example/cnn-1080.ts').rawName, 'CNN 1080p Main');
      assert.equal(byUrl.get('https://cdn.example/cnn-720.ts').rawName, 'CNN 720p Backup');
      assert.deepEqual(byUrl.get('https://cdn.example/cnn-1080.ts').headers, {
        'User-Agent': 'MyUA/1',
        Referer: 'https://ref.example/',
        'X-Token': 'abc'
      });
    } finally {
      db.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('blocks 6to4, local NAT64, Teredo IPv6 bypasses and strips mixed-case auth headers on cross-origin redirects', async () => {
    assert.equal(isIpAllowed('2002:7f00:1::').allowed, false);
    assert.equal(isIpAllowed('2002:a9fe:a9fe::').allowed, false);
    assert.equal(isIpAllowed('2002:a9fe:a9fe::', { trustedPrivateCidrs: ['::/0'] }).allowed, false);
    assert.equal(isIpAllowed('64:ff9b:1::127.0.0.1').allowed, false);
    assert.equal(isIpAllowed('2001:0::1').allowed, false);

    let destHeaders = null;
    const destServer = http.createServer((req, res) => {
      destHeaders = req.headers;
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('ok');
    });
    await new Promise((r) => destServer.listen(0, '127.0.0.1', r));
    const destPort = destServer.address().port;

    const srcServer = http.createServer((req, res) => {
      res.writeHead(302, { Location: `http://127.0.0.1:${destPort}/final` });
      res.end('redirecting');
    });
    await new Promise((r) => srcServer.listen(0, '127.0.0.1', r));
    const srcPort = srcServer.address().port;

    try {
      const res = await safeHttpRequest(
        `http://127.0.0.1:${srcPort}/start`,
        {
          headers: {
            AUTHORIZATION: 'Bearer secret',
            COOKIE: 'sid=123',
            'X-Keep': 'yes'
          }
        },
        { trustedPrivateCidrs: ['127.0.0.1/32'] }
      );
      await res.body.text();
      assert.equal(destHeaders.authorization, undefined);
      assert.equal(destHeaders.cookie, undefined);
      assert.equal(destHeaders['x-keep'], 'yes');
    } finally {
      srcServer.close();
      destServer.close();
    }
  });

  it('readBoundedBody handles exact maxBytes without false truncation and flags mid-stream errors', async () => {
    const exact = Readable.from([Buffer.alloc(100, 0x41)]);
    const rExact = await readBoundedBody(exact, { maxBytes: 100, timeoutMs: 2000 });
    assert.equal(rExact.buffer.length, 100);
    assert.equal(rExact.truncated, false);
    assert.equal(rExact.errored, false);

    const over = Readable.from([Buffer.alloc(101, 0x41)]);
    const rOver = await readBoundedBody(over, { maxBytes: 100, timeoutMs: 2000 });
    assert.equal(rOver.buffer.length, 100);
    assert.equal(rOver.truncated, true);

    const broken = new Readable({
      read() {
        if (!this._sent) {
          this._sent = true;
          this.push(Buffer.from('#EXTM3U\n'));
        } else {
          this.destroy(new Error('ECONNRESET'));
        }
      }
    });
    const rBroken = await readBoundedBody(broken, { maxBytes: 1000, timeoutMs: 2000 });
    assert.equal(rBroken.errored, true);
    assert.equal(rBroken.truncated, true);

    // looksLikeTextOrHtml catches BOM HTML and UTF-8 JSON
    assert.equal(looksLikeTextOrHtml(Buffer.from('\uFEFF<!DOCTYPE html><html></html>')), true);
    assert.equal(looksLikeTextOrHtml(Buffer.from('{"error":"Accès refusé"}')), true);
  });

  it('selects highest-resolution HLS variant, counts connect timeouts, and fixes parser edge cases', async () => {
    let requestedVariant = null;
    const server = http.createServer((req, res) => {
      if (req.url === '/master.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end([
          '#EXTM3U',
          '#EXT-X-STREAM-INF:BANDWIDTH=64000',
          '/audio-only.m3u8',
          '#EXT-X-STREAM-INF:BANDWIDTH=500000,RESOLUTION=640x360',
          '/low.m3u8',
          '#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080',
          '/high.m3u8'
        ].join('\n'));
        return;
      }
      requestedVariant = req.url;
      res.writeHead(404);
      res.end();
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    try {
      const config = loadConfig({ DB_PATH: ':memory:', TRUSTED_PRIVATE_CIDRS: '127.0.0.1/32', HOST_PROBE_SPACING_MS: '0' });
      const limiter = new HostLimiter(config);
      await probeHttpStages({ url: `http://127.0.0.1:${server.address().port}/master.m3u8`, headers: null }, config, limiter);
      assert.equal(requestedVariant, '/high.m3u8');

      limiter.recordOutcome('t.example', { ok: false, errorCode: 'UND_ERR_CONNECT_TIMEOUT' });
      const stats = limiter.drainStats();
      assert.equal(stats.find((s) => s.hostname === 't.example').timeouts, 1);
    } finally {
      server.close();
    }

    // Parsers: leading comment before #EXTM3U, Kodi pipe headers in .txt, multi-pipe names, headerless URL-first CSV, #EXTINF leak, dedupe name upgrade
    const txtWithCommentM3u = parseTextContent('# My Channels\n#EXTM3U\n#EXTINF:-1 group-title="News",CNN\nhttps://a.example/cnn.ts');
    assert.equal(txtWithCommentM3u.length, 1);
    assert.equal(txtWithCommentM3u[0].rawName, 'CNN');
    assert.equal(txtWithCommentM3u[0].rawGroup, 'News');

    const txtPipeHeaders = parseTextContent(
      'US | News | CNN | https://a.example/cnn.m3u8|User-Agent=VLC&Referer=https://ref.example/\n' +
      'https://a.example/bare.m3u8|User-Agent=BareUA'
    );
    assert.equal(txtPipeHeaders[0].rawGroup, 'US');
    assert.equal(txtPipeHeaders[0].rawName, 'News | CNN');
    assert.deepEqual(txtPipeHeaders[0].headers, { 'User-Agent': 'VLC', Referer: 'https://ref.example/' });
    assert.deepEqual(txtPipeHeaders[1].headers, { 'User-Agent': 'BareUA' });

    const csvUrlFirst = parseCsvContent('https://a.example/1.ts,BBC One,UK');
    assert.equal(csvUrlFirst[0].url, 'https://a.example/1.ts');
    assert.equal(csvUrlFirst[0].rawName, 'BBC One');

    const m3uLeak = parseIptvM3u([
      '#EXTM3U',
      '#EXTINF:-1,Broken Entry Without URL',
      '#EXTVLCOPT:http-user-agent=LeakedUA',
      '#EXTGRP:LeakedGroup',
      '#EXTINF:-1,Clean Entry',
      'https://a.example/clean.ts'
    ].join('\n'));
    assert.equal(m3uLeak.length, 1);
    assert.equal(m3uLeak[0].rawName, 'Clean Entry');
    assert.equal(m3uLeak[0].headers, null);
    assert.equal(m3uLeak[0].rawGroup, null);

    const deduped = deduplicateEntries([
      { url: 'https://a.example/live.ts', rawName: 'a.example #1', headers: { 'User-Agent': 'UA1' } },
      { url: 'https://a.example/live.ts', rawName: 'Real Channel Name', headers: { Referer: 'https://r.example/' } }
    ]);
    assert.equal(deduped[0].rawName, 'Real Channel Name');
    assert.deepEqual(deduped[0].headers, { 'User-Agent': 'UA1', Referer: 'https://r.example/' });
  });

  it('respects DEAD_RECHECK_HOURS for remote playlist children during scheduled scans', async () => {
    let deadChildHits = 0;
    const server = http.createServer((req, res) => {
      if (req.url === '/pl.m3u') {
        res.writeHead(200, { 'Content-Type': 'audio/x-mpegurl' });
        res.end(`#EXTM3U\n#EXTINF:-1,Dead Child\nhttp://127.0.0.1:${server.address().port}/dead.ts\n`);
        return;
      }
      if (req.url === '/dead.ts') {
        deadChildHits += 1;
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const docDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dead-recheck-'));
    fs.writeFileSync(path.join(docDir, 'tv.txt'), `http://127.0.0.1:${server.address().port}/pl.m3u\n`);
    const config = loadConfig({
      DOC_DIR: docDir,
      DB_PATH: ':memory:',
      TRUSTED_PRIVATE_CIDRS: '127.0.0.1/32',
      HOST_PROBE_SPACING_MS: '0',
      DEAD_RECHECK_HOURS: '12'
    });
    const db = openDatabase(':memory:');
    const repo = new AddonRepository(db, config);
    const scanner = new SourceScanner(repo, config);
    try {
      await scanner.runScan({ trigger: 'manual' });
      assert.equal(deadChildHits, 1);

      // Scheduled scan (includeRecentlyDead=false) must NOT re-test the recently dead remote child
      await scanner.runScan({ trigger: 'scheduled', includeRecentlyDead: false });
      assert.equal(deadChildHits, 1);
    } finally {
      server.close();
      db.close();
      fs.rmSync(docDir, { recursive: true, force: true });
    }
  });
});
