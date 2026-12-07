import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  episodeId,
  isAdultLabel,
  movieId,
  normalizeMovie,
  parseEpisodeId,
  parsePortalUrls,
  stablePortalId
} from '../src/vod/xtreamVod.js';
import { VodStore } from '../src/vod/vodStore.js';

const PORTAL_URL = 'https://portal.example:8080/get.php?username=user%40name&password=p%26ss&type=m3u_plus&output=ts';
const PORTAL = {
  id: stablePortalId(PORTAL_URL),
  url: 'https://portal.example:8080/player_api.php?username=user%40name&password=p%26ss'
};

describe('Xtream VOD normalization', () => {
  it('parses and deduplicates credentialed portal URLs without retaining get.php', () => {
    const portals = parsePortalUrls([
      PORTAL_URL,
      PORTAL_URL,
      'not-a-url',
      'https://other.example/player_api.php?username=u&password=p'
    ].join('\n'));

    assert.equal(portals.length, 2);
    assert.match(portals[0].url, /player_api\.php\?/);
    assert.equal(new URL(portals[0].url).searchParams.get('password'), 'p&ss');
  });

  it('flags adult categories and names conservatively', () => {
    assert.equal(isAdultLabel('XXX Adult'), true);
    assert.equal(isAdultLabel('Pelis Eróticas'), true);
    assert.equal(isAdultLabel('18+ Movies'), true);
    assert.equal(isAdultLabel('Sports'), false);
    assert.equal(isAdultLabel('Documentary'), false);
  });

  it('builds credential-safe IDs and a playable movie URL', () => {
    const movie = normalizeMovie(PORTAL, {
      stream_id: 42,
      name: 'A Movie',
      category_id: '7',
      container_extension: 'mkv',
      stream_icon: '/images/a.jpg',
      year: '2024',
      rating: '7.4'
    }, new Map([['7', 'Films']]));

    assert.equal(movie.id, movieId(PORTAL.id, 42));
    assert.equal(movie.group, 'Films');
    assert.equal(movie.poster, 'https://portal.example:8080/images/a.jpg');
    assert.equal(movie.year, 2024);
    assert.equal(movie.rating, 7.4);
    assert.equal(movie.isAdult, false);
    assert.match(movie.streamUrl, /\/movie\/user%40name\/p%26ss\/42\.mkv$/);
    assert.equal(movie.id.includes('password'), false);
  });

  it('round-trips series episode IDs and preserves extension', () => {
    const id = episodeId(PORTAL.id, 99, 1234, 'mkv');
    assert.deepEqual(parseEpisodeId(id), {
      portalId: PORTAL.id,
      seriesId: '99',
      episodeId: '1234',
      extension: 'mkv'
    });
    assert.equal(parseEpisodeId('not-an-episode'), null);
  });
});

describe('VodStore querying and streaming', () => {
  it('hot-reloads a replaced cache and keeps the old catalog if the new file is malformed', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vod-reload-test-'));
    const cachePath = path.join(tmpDir, 'vod-cache.json');
    try {
      const portal = { ...PORTAL, host: 'portal.example:8080' };
      const first = normalizeMovie(portal, {
        stream_id: 10,
        name: 'Before Reload',
        category_id: '1'
      }, new Map([['1', 'Movies']]));
      await fs.writeFile(cachePath, JSON.stringify({ version: 1, portals: [portal], movies: [first], series: [] }));

      const store = new VodStore({ cachePath }).load();
      assert.equal(store.counts().movies, 1);

      const second = normalizeMovie(portal, {
        stream_id: 11,
        name: 'After Reload',
        category_id: '1'
      }, new Map([['1', 'Movies']]));
      await fs.writeFile(cachePath, JSON.stringify({ version: 1, portals: [portal], movies: [first, second], series: [] }));

      const reloaded = store.reload();
      assert.equal(reloaded.ok, true);
      assert.equal(store.counts().movies, 2);
      assert.equal(store.getMovie(second.id)?.name, 'After Reload');

      await fs.writeFile(cachePath, '{not-json');
      const failed = store.reload();
      assert.equal(failed.ok, false);
      assert.equal(store.counts().movies, 2, 'malformed replacement must not wipe the live catalog');
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('loads the cache, separates NSFW catalogs, and builds movie/series streams', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vod-store-test-'));
    const cachePath = path.join(tmpDir, 'vod-cache.json');
    try {
      const portal = { ...PORTAL, host: 'portal.example:8080' };
      const movie = normalizeMovie(portal, {
        stream_id: 1,
        name: 'Normal Movie',
        category_id: '1',
        container_extension: 'mp4'
      }, new Map([['1', 'Movies']]));
      const adultMovie = normalizeMovie(portal, {
        stream_id: 2,
        name: 'Adult Movie',
        category_id: '2',
        container_extension: 'mp4'
      }, new Map([['2', 'XXX Adult']]));
      const show = {
        id: 'docseries_abc',
        kind: 'series',
        portalId: portal.id,
        xtreamSeriesId: '99',
        name: 'A Show',
        group: 'Drama',
        isAdult: false,
        year: 2023
      };

      await fs.writeFile(cachePath, JSON.stringify({
        version: 1,
        portals: [portal],
        movies: [movie, adultMovie],
        series: [show]
      }));

      const store = new VodStore({ cachePath }).load();
      assert.deepEqual(store.counts(), {
        movies: 2,
        series: 1,
        adultMovies: 1,
        adultSeries: 0,
        portals: 1
      });

      assert.equal(store.query('movie', { adult: false }).items.length, 1);
      assert.equal(store.query('movie', { adult: true }).items[0].name, 'Adult Movie');
      assert.equal(store.query('series', { adult: false, genre: 'Drama' }).items.length, 1);
      assert.equal(store.query('movie', { adult: false, search: 'normal' }).items.length, 1);
      assert.equal(store.query('movie', { adult: false, skip: 1 }).items.length, 0);

      const movieStreams = store.movieStreams(movie);
      assert.equal(movieStreams.length, 1);
      assert.match(movieStreams[0].url, /\/movie\/user%40name\/p%26ss\/1\.mp4$/);
      assert.equal(JSON.stringify(store.movieMeta(movie)).includes('p%26ss'), false);

      const epId = episodeId(portal.id, '99', '1234', 'mkv');
      const seriesStreams = store.seriesStreams(epId);
      assert.equal(seriesStreams.length, 1);
      assert.equal(seriesStreams[0].title, 'A Show');
      assert.match(seriesStreams[0].url, /\/series\/user%40name\/p%26ss\/1234\.mkv$/);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
