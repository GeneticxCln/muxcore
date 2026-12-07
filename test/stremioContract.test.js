import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { loadConfig } from '../src/config.js';
import { openDatabase } from '../src/db/database.js';
import { AddonRepository } from '../src/db/repository.js';
import { groupParsedEntries } from '../src/grouping/channelGrouper.js';
import { createApp } from '../src/server/index.js';

async function getJson(url) {
  const res = await fetch(url);
  const body = await res.json();
  return { status: res.status, headers: res.headers, body };
}

describe('Stremio Addon Protocol contract tests (catalog, grouping, pagination, grace, headers)', () => {
  let db;
  let repo;
  let server;
  let baseUrl;
  let config;

  before(async () => {
    config = loadConfig({
      DB_PATH: ':memory:',
      CATALOG_PAGE_SIZE: '100',
      GROUPING_MODE: 'tvg-id',
      REMOVED_FROM_DOC_POLICY: 'grace',
      GRACE_WINDOW_MINUTES: '120',
      CIRCUIT_BREAKER_MIN_ACTIVE: '500'
    });
    db = openDatabase(':memory:');
    repo = new AddonRepository(db, config);

    const app = createApp({ repo, config });
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(() => {
    server?.close();
    db?.close();
  });

  it('handles empty catalog & empty genres gracefully on initial boot', async () => {
    const preflight = await fetch(`${baseUrl}/manifest.json`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://app.strem.io',
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Private-Network': 'true'
      }
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), '*');
    assert.equal(preflight.headers.get('access-control-allow-private-network'), 'true');

    const manifest = await getJson(`${baseUrl}/manifest.json`);
    assert.equal(manifest.status, 200);
    assert.equal(manifest.headers.get('access-control-allow-origin'), '*');
    assert.equal(manifest.headers.get('access-control-allow-private-network'), 'true');
    assert.deepEqual(manifest.body.types, ['tv']);
    assert.deepEqual(manifest.body.resources, ['catalog', 'meta', 'stream']);
    // No empty genre options array when zero channels exist
    const genreExtra = manifest.body.catalogs[0].extra.find((e) => e.name === 'genre');
    assert.equal(genreExtra, undefined);

    const cat = await getJson(`${baseUrl}/catalog/tv/doc_tv_channels.json`);
    assert.deepEqual(cat.body, { metas: [] });
  });

  it('returns empty meta/stream responses for malformed channel IDs instead of throwing', async () => {
    // '%25' decodes to a lone '%', which used to make a second decodeURIComponent throw URIError -> HTTP 500
    for (const problemId of ['%25.json', 'docsrc_%25.json', 'not-a-channel.json']) {
      const meta = await getJson(`${baseUrl}/meta/tv/${problemId}`);
      assert.equal(meta.status, 200, `meta ${problemId}`);
      assert.deepEqual(meta.body, { meta: null });

      const stream = await getJson(`${baseUrl}/stream/tv/${problemId}`);
      assert.equal(stream.status, 200, `stream ${problemId}`);
      assert.deepEqual(stream.body, { streams: [] });
    }
  });

  it('supports >100 channels deterministic pagination, duplicate channel names, multi-page search, grouped fallback streams, custom headers, and grace-period missing channels', async () => {
    const rawEntries = [];

    // 1. 125 channels across two genres ("News", "Sports"), including intentional duplicate display names with different tvg-ids
    for (let i = 1; i <= 125; i += 1) {
      rawEntries.push({
        url: `https://cdn.example/ch_${i}.m3u8`,
        rawName: i <= 2 ? 'Regional Feed' : `Test Channel ${String(i).padStart(3, '0')}`,
        rawGroup: i % 2 === 0 ? 'Sports' : 'News',
        rawTvgId: `tvg_${i}`,
        rawLogo: `https://img.example/${i}.png`,
        headers: i === 1 ? { 'User-Agent': 'CustomTV/1.0', Referer: 'https://ref.example/' } : null
      });
    }

    // 2. Second mirror source for channel #1 (same tvg-id='tvg_1', higher resolution & lower latency, distinct rawName)
    rawEntries.push({
      url: 'https://backup.example/ch_1_fhd.ts',
      rawName: 'Regional Feed FHD Mirror',
      rawGroup: 'News',
      rawTvgId: 'tvg_1',
      rawLogo: 'https://img.example/1.png',
      headers: null
    });

    const grouped = groupParsedEntries(rawEntries, {
      groupingMode: config.groupingMode,
      idPrefix: config.idPrefix
    });
    const saved = repo.upsertChannelsAndSourcesBatch(grouped);

    const t0 = '2026-12-07T10:00:00.000Z';
    const scan1 = repo.createScan({ startedAt: t0, totalUrls: saved.length });
    repo.recordScanResultsBatch(
      scan1,
      saved.map((s, idx) => ({
        sourceId: s.sourceId,
        stage: 'playable',
        sourceType: s.url.endsWith('.m3u8') ? 'hls' : 'direct_media',
        latencyMs: idx === saved.length - 1 ? 80 : 150 + (idx % 50),
        resolution: idx === saved.length - 1 ? '1080p' : '720p',
        videoCodec: 'h264',
        audioCodec: 'aac',
        checkedAt: t0
      }))
    );
    repo.finalizeScan(scan1, {
      nowIso: t0,
      docSnapshotComplete: true,
      seenLocalSourceIds: saved.map((s) => s.sourceId)
    });

    // Simulate channel #3 disappearing from doc/ during grace window (15 mins later)
    const t1 = '2026-12-07T10:15:00.000Z';
    const missingId = saved[2].sourceId;
    const scan2 = repo.createScan({ startedAt: t1, totalUrls: saved.length - 1 });
    repo.finalizeScan(scan2, {
      nowIso: t1,
      docSnapshotComplete: true,
      seenLocalSourceIds: saved.filter((s) => s.sourceId !== missingId).map((s) => s.sourceId)
    });

    // Verify manifest now includes populated genres
    const manifest = await getJson(`${baseUrl}/manifest.json`);
    const genreExtra = manifest.body.catalogs[0].extra.find((e) => e.name === 'genre');
    assert.deepEqual(genreExtra.options, ['News', 'Sports']);

    // Verify >100 channel deterministic pagination (Page 1 = 100, Page 2 = 25, Page 3 = 0, zero overlap)
    const page1 = await getJson(`${baseUrl}/catalog/tv/doc_tv_channels.json`);
    const page2 = await getJson(`${baseUrl}/catalog/tv/doc_tv_channels/skip=100.json`);
    const page3 = await getJson(`${baseUrl}/catalog/tv/doc_tv_channels/skip=200.json`);

    assert.equal(page1.body.metas.length, 100);
    assert.equal(page2.body.metas.length, 25);
    assert.equal(page3.body.metas.length, 0);

    const allIds = [...page1.body.metas, ...page2.body.metas].map((m) => m.id);
    assert.equal(new Set(allIds).size, 125, 'Pagination must have zero duplicate or skipped IDs');

    // Duplicate display names ("Regional Feed" for tvg_1 and tvg_2) both appear with distinct stable IDs
    const regionals = [...page1.body.metas, ...page2.body.metas].filter((m) => m.name === 'Regional Feed');
    assert.equal(regionals.length, 2);
    assert.notEqual(regionals[0].id, regionals[1].id);

    // Channel #3 (missing from doc/ but within grace window) is still served
    assert.ok(allIds.includes(saved[2].channelId));

    // Genre filtering + multi-page search
    const sports = await getJson(`${baseUrl}/catalog/tv/doc_tv_channels/genre=Sports.json`);
    assert.equal(sports.body.metas.length, 62);
    assert.ok(sports.body.metas.every((m) => m.genres[0] === 'Sports'));

    const searchPage1 = await getJson(`${baseUrl}/catalog/tv/doc_tv_channels/search=Test%20Channel&skip=0.json`);
    const searchPage2 = await getJson(`${baseUrl}/catalog/tv/doc_tv_channels/search=Test%20Channel&skip=100.json`);
    assert.equal(searchPage1.body.metas.length, 100);
    assert.equal(searchPage2.body.metas.length, 23);

    // Meta endpoint for grouped channel #1
    const ch1Id = saved[0].channelId;
    const metaRes = await getJson(`${baseUrl}/meta/tv/${ch1Id}.json`);
    assert.equal(metaRes.body.meta.id, ch1Id);
    assert.equal(metaRes.body.meta.posterShape, 'square');
    assert.match(metaRes.body.meta.description, /2 verified streams/);

    // Stream endpoint for grouped channel #1: returns both mirrors sorted by resolution/latency, preserving rawName + proxyHeaders
    const streamRes = await getJson(`${baseUrl}/stream/tv/${ch1Id}.json`);
    assert.equal(streamRes.body.streams.length, 2);
    assert.equal(streamRes.body.streams[0].url, 'https://backup.example/ch_1_fhd.ts');
    assert.match(streamRes.body.streams[0].title, /^Regional Feed FHD Mirror/);
    assert.equal(streamRes.body.streams[0].behaviorHints.notWebReady, true);
    assert.equal(streamRes.body.streams[0].behaviorHints.proxyHeaders, undefined);

    assert.equal(streamRes.body.streams[1].url, 'https://cdn.example/ch_1.m3u8');
    assert.match(streamRes.body.streams[1].title, /^Regional Feed/);
    assert.deepEqual(streamRes.body.streams[1].behaviorHints, {
      notWebReady: true,
      proxyHeaders: {
        request: {
          'User-Agent': 'CustomTV/1.0',
          Referer: 'https://ref.example/'
        }
      }
    });
  });
});
