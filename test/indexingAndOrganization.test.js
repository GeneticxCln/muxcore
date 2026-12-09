import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import {
  classifyLiveChannel,
  classifyVodItem,
  extractQuality,
  parseAddedEpoch
} from '../src/metadata/classifier.js';
import { parseIptvM3u } from '../src/parsers/m3uParser.js';
import { openDatabase } from '../src/db/database.js';
import { AddonRepository } from '../src/db/repository.js';
import { loadConfig } from '../src/config.js';
import { VodStore } from '../src/vod/vodStore.js';
import { createStremioRouter } from '../src/server/stremioRoutes.js';

test('classifier extracts country, language, genre, quality, and addedAt accurately', () => {
  // iptv-org tvg-id ccTLD
  const chUs = classifyLiveChannel({
    name: '00s Replay',
    group: 'Movies',
    tvgId: '00sReplay.us@SD'
  });
  assert.equal(chUs.country, 'US');
  assert.equal(chUs.language, 'English');
  assert.equal(chUs.category, 'Movies');

  // Ambiguous IPTV prefix "|GR| GERMAN MOVIES" -> DE / German (NOT Greece)
  const vodDe = classifyVodItem({
    name: 'Der Film (2024) 4K',
    group: '|GR| GERMAN MOVIES - غير مترجم',
    rating: 7.8,
    added: '1730000000',
    mirrorCount: 3
  });
  assert.equal(vodDe.country, 'DE');
  assert.equal(vodDe.language, 'German');
  assert.equal(vodDe.quality, '4K');
  assert.equal(vodDe.year, 2024);
  assert.equal(vodDe.addedAt, 1730000000);
  assert.ok(vodDe.popularityScore > 90);

  // Emoji flag + Spanish sports
  const chMx = classifyLiveChannel({
    name: 'TUDN HD',
    group: '🇲🇽 MEXICO DEPORTES'
  });
  assert.equal(chMx.country, 'MX');
  assert.equal(chMx.language, 'Spanish');
  assert.equal(chMx.category, 'Sports');

  // Multi-genre multilingual VOD series + ISO date
  const vodEs = classifyVodItem({
    name: 'La Serie',
    group: '⭐ SERIES DORAMAS',
    rawGenre: 'Crimen / Sci-Fi & Fantasy, Terror',
    added: '2025-11-15'
  });
  assert.ok(vodEs.genres.includes('Crime'));
  assert.ok(vodEs.genres.includes('Sci-Fi'));
  assert.ok(vodEs.genres.includes('Fantasy'));
  assert.ok(vodEs.genres.includes('Horror'));
  assert.ok(vodEs.genres.includes('Drama'));
  assert.equal(vodEs.addedAt, Math.floor(Date.parse('2025-11-15') / 1000));

  // Quality & added epoch edge cases
  assert.equal(extractQuality({ resolution: '3840x2160' }), '4K');
  assert.equal(extractQuality({ resolution: '1920x1080' }), '1080p');
  assert.equal(extractQuality({ resolution: '1280x720' }), '720p');
  assert.equal(parseAddedEpoch('1730000000000'), 1730000000);
});

test('m3uParser preserves tvg-country and tvg-language attributes', () => {
  const m3u = [
    '#EXTM3U',
    '#EXTINF:-1 tvg-id="ProTV.ro@HD" tvg-country="RO" tvg-language="Romanian" group-title="Entertainment",Pro TV HD',
    'http://example.com/protv.m3u8'
  ].join('\n');
  const entries = parseIptvM3u(m3u, 'test.m3u');
  assert.equal(entries.length, 1);
  assert.equal(entries[0].rawCountry, 'RO');
  assert.equal(entries[0].rawLanguage, 'Romanian');
});

test('Live TV SQLite FTS5, facets, and server-side sorting work end-to-end', () => {
  const db = openDatabase(':memory:');
  const config = loadConfig({ DB_PATH: ':memory:', MIN_SERVE_STAGE: 'playable' });
  const repo = new AddonRepository(db, config);

  const saved = repo.upsertChannelsAndSourcesBatch([
    {
      channelId: 'docsrc_us_espn',
      canonicalKey: 'espn_us',
      displayName: 'US | ESPN 4K',
      groupName: 'US | SPORTS',
      rawName: 'US | ESPN 4K',
      rawGroup: 'US | SPORTS',
      rawTvgId: 'ESPN.us@HD',
      url: 'http://example.com/espn.m3u8'
    },
    {
      channelId: 'docsrc_ro_news',
      canonicalKey: 'digi24_ro',
      displayName: 'Digi24 HD',
      groupName: 'Romania News',
      rawName: 'Digi24 HD',
      rawGroup: 'Romania News',
      rawCountry: 'RO',
      rawLanguage: 'Romanian',
      url: 'http://example.com/digi24.m3u8'
    }
  ], '2026-01-01T00:00:00.000Z');

  // Activate both sources with different resolutions & latencies
  db.prepare(`UPDATE sources SET is_active = 1, stage = 'playable', resolution = '3840x2160', latency_ms = 120 WHERE id = ?`).run(saved[0].sourceId);
  db.prepare(`UPDATE sources SET is_active = 1, stage = 'playable', resolution = '1920x1080', latency_ms = 40 WHERE id = ?`).run(saved[1].sourceId);

  const facets = repo.getChannelFacets();
  assert.equal(facets.countries.length, 2);
  assert.ok(facets.countries.some((c) => c.code === 'US' && c.count === 1));
  assert.ok(facets.countries.some((c) => c.code === 'RO' && c.count === 1));
  assert.ok(facets.categories.some((c) => c.name === 'Sports' && c.count === 1));
  assert.ok(facets.categories.some((c) => c.name === 'News' && c.count === 1));
  assert.equal(facets.qualities['4k'], 1);

  // Filter by country + quality
  const usOnly = repo.queryChannelsPaginated({ country: 'US', quality: '4k' });
  assert.equal(usOnly.total, 1);
  assert.equal(usOnly.items[0].id, 'docsrc_us_espn');
  assert.equal(usOnly.items[0].country, 'US');
  assert.equal(usOnly.items[0].language, 'English');
  assert.equal(usOnly.items[0].category, 'Sports');

  // Sort by latency -> Digi24 (40ms) comes first
  const byLatency = repo.queryChannelsPaginated({ sort: 'latency' });
  assert.equal(byLatency.items[0].id, 'docsrc_ro_news');

  // Sort by quality -> ESPN 4K (2160p) comes first
  const byQuality = repo.queryChannelsPaginated({ sort: 'quality' });
  assert.equal(byQuality.items[0].id, 'docsrc_us_espn');

  // FTS5 search matches language / country / channel name
  const ftsHit = repo.queryChannelsPaginated({ search: 'Romanian' });
  assert.equal(ftsHit.total, 1);
  assert.equal(ftsHit.items[0].id, 'docsrc_ro_news');

  db.close();
});

test('VOD SQLite v3 supports multi-genre, country, language, year, rating, quality, and server-side sorting', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vod-v3-test-'));
  const cachePath = path.join(tmpDir, 'vod-cache.json');
  const indexDbPath = path.join(tmpDir, 'vod-index.sqlite');

  try {
    const cache = {
      generatedAt: '2026-12-09T00:00:00.000Z',
      portals: [{ id: 'p1', host: 'portal.example', url: 'http://portal.example' }],
      movies: [
        {
          id: 'docvod_m1',
          kind: 'movie',
          portalId: 'p1',
          name: 'Alpha Matrix 4K (2025)',
          group: '|EN| ACTION SCI-FI',
          year: 2025,
          rating: 8.7,
          added: '1796000000',
          isAdult: false,
          mirrors: [{ portalId: 'p1', streamUrl: 'http://portal.example/1.mp4' }, { portalId: 'p2', streamUrl: 'http://p2.example/1.mp4' }]
        },
        {
          id: 'docvod_m2',
          kind: 'movie',
          portalId: 'p1',
          name: 'Zebra Horror Classic (1984)',
          group: '⭐ VOD TERROR',
          year: 1984,
          rating: 6.1,
          added: '1700000000',
          isAdult: false
        },
        {
          id: 'docvod_m3',
          kind: 'movie',
          portalId: 'p1',
          name: 'Berlin Thriller (2026)',
          group: '|GR| GERMAN MOVIES',
          genre: 'Thriller, Crime',
          year: 2026,
          rating: 9.1,
          added: '1796700000',
          isAdult: false
        }
      ],
      series: []
    };
    fs.writeFileSync(cachePath, JSON.stringify(cache), 'utf8');

    const store = new VodStore({ cachePath, indexDbPath });
    store.load();

    // Multi-genre: Alpha Matrix matches both Action AND Sci-Fi
    assert.equal(store.query('movie', { category: 'Action' }).total, 1);
    assert.equal(store.query('movie', { category: 'Sci-Fi' }).total, 1);
    assert.equal(store.query('movie', { category: 'Crime' }).items[0].id, 'docvod_m3');

    // Server-side sorting across entire catalog
    const byNewest = store.query('movie', { sort: 'newest', limit: 2 });
    assert.deepEqual(byNewest.items.map((x) => x.id), ['docvod_m3', 'docvod_m1']);

    const byRating = store.query('movie', { sort: 'rating' });
    assert.deepEqual(byRating.items.map((x) => x.id), ['docvod_m3', 'docvod_m1', 'docvod_m2']);

    const byYear = store.query('movie', { sort: 'year' });
    assert.deepEqual(byYear.items.map((x) => x.id), ['docvod_m3', 'docvod_m1', 'docvod_m2']);

    // Facet filtering: German movies, 4K quality, minRating, decade
    assert.equal(store.query('movie', { country: 'DE', language: 'German' }).items[0].id, 'docvod_m3');
    assert.equal(store.query('movie', { quality: '4K' }).items[0].id, 'docvod_m1');
    assert.equal(store.query('movie', { minRating: 8.5 }).total, 2);
    assert.equal(store.query('movie', { maxYear: 1989 }).items[0].id, 'docvod_m2');

    // Combined FTS5 search + facet filter
    const ftsFacet = store.query('movie', { search: 'thriller', country: 'DE', sort: 'rating' });
    assert.equal(ftsFacet.total, 1);
    assert.equal(ftsFacet.items[0].id, 'docvod_m3');

    // Facets summary counts
    const facets = store.facets('movie');
    assert.ok(facets.countries.some((c) => c.code === 'DE' && c.count === 1));
    assert.ok(facets.languages.some((l) => l.name === 'English' && l.count === 1));
    assert.ok(facets.categories.some((c) => c.name === 'Horror' && c.count === 1));
    assert.ok(facets.decades.some((d) => d.id === 'classic' && d.count === 1));

    store.close();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Stremio exposes Popular, New, Country, and Language catalogs', async () => {
  const db = openDatabase(':memory:');
  const config = loadConfig({ DB_PATH: ':memory:', MIN_SERVE_STAGE: 'playable' });
  const repo = new AddonRepository(db, config);

  const saved = repo.upsertChannelsAndSourcesBatch([
    {
      channelId: 'docsrc_fr_1',
      canonicalKey: 'tf1_fr',
      displayName: 'FR | TF1 HD',
      groupName: 'France',
      rawName: 'FR | TF1 HD',
      rawGroup: 'France',
      url: 'http://example.com/tf1.m3u8'
    }
  ]);
  db.prepare(`UPDATE sources SET is_active = 1, stage = 'playable', resolution = '1920x1080' WHERE id = ?`).run(saved[0].sourceId);

  const vod = new VodStore();
  vod.movies = [
    {
      id: 'docvod_a',
      kind: 'movie',
      portalId: 'p1',
      name: 'Movie One (2025)',
      group: '|FR| FRANCE ACTION',
      year: 2025,
      rating: 8.4,
      added: '1796500000',
      isAdult: false
    }
  ];
  vod.loaded = true;

  const app = express();
  app.use(createStremioRouter(repo, config, vod));
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = server.address().port;

  try {
    const manifest = await fetch(`http://127.0.0.1:${port}/manifest.json`).then((r) => r.json());
    const ids = manifest.catalogs.map((c) => c.id);
    assert.ok(ids.includes('doc_tv_countries'));
    assert.ok(ids.includes('doc_tv_languages'));
    assert.ok(ids.includes('doc_vod_movies_popular'));
    assert.ok(ids.includes('doc_vod_movies_new'));
    assert.ok(ids.includes('doc_vod_movies_countries'));
    assert.ok(ids.includes('doc_vod_movies_languages'));

    const popCat = await fetch(`http://127.0.0.1:${port}/catalog/movie/doc_vod_movies_popular/genre=Action.json`).then((r) => r.json());
    assert.equal(popCat.metas.length, 1);
    assert.equal(popCat.metas[0].imdbRating, '8.4');

    const countryTv = await fetch(
      `http://127.0.0.1:${port}/catalog/tv/doc_tv_countries/genre=${encodeURIComponent('France (FR)')}.json`
    ).then((r) => r.json());
    assert.equal(countryTv.metas.length, 1);
    assert.equal(countryTv.metas[0].id, 'docsrc_fr_1');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});
