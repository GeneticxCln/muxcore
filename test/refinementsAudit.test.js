import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { openDatabase } from '../src/db/database.js';
import { AddonRepository } from '../src/db/repository.js';
import { XmltvService } from '../src/checker/xmltvService.js';
import { createDashboardRouter } from '../src/server/dashboardRoutes.js';
import { createApp } from '../src/server/index.js';
import { SourceScanner } from '../src/checker/scanner.js';

describe('Full Project Refinements & New Operator API Tests', () => {
  it('Smart Scan (manual + includeRecentlyDead: false) skips recently dead URLs while Deep Scan re-tests them', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-scan-test-'));
    const docDir = path.join(tmpDir, 'doc');
    fs.mkdirSync(docDir, { recursive: true });
    let hits = 0;
    const server = http.createServer((_req, res) => {
      hits += 1;
      res.writeHead(404);
      res.end('not found');
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const deadUrl = `http://127.0.0.1:${server.address().port}/dead.m3u8`;
    fs.writeFileSync(path.join(docDir, 'tv.txt'), `#EXTM3U\n#EXTINF:-1,Dead Ch\n${deadUrl}\n`, 'utf8');

    const config = loadConfig({
      DOC_DIR: docDir,
      DATA_DIR: path.join(tmpDir, 'data'),
      DB_PATH: ':memory:',
      TRUSTED_PRIVATE_CIDRS: '127.0.0.1/32',
      DEAD_RECHECK_HOURS: '12'
    });
    const db = openDatabase(':memory:');
    const repo = new AddonRepository(db, config);
    const scanner = new SourceScanner(repo, config);

    try {
      // First scan marks URL as dead
      await scanner.runScan({ trigger: 'manual', includeRecentlyDead: true });
      assert.equal(hits, 1);

      // Smart Scan explicitly passes includeRecentlyDead: false -> MUST skip recently dead URL
      await scanner.runScan({ trigger: 'manual', includeRecentlyDead: false });
      assert.equal(hits, 1, 'Smart Scan must not re-test recently dead URL within cooldown');

      // Deep Scan passes includeRecentlyDead: true -> MUST re-test
      await scanner.runScan({ trigger: 'manual', includeRecentlyDead: true });
      assert.equal(hits, 2, 'Deep Scan must re-test recently dead URL');
    } finally {
      server.close();
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('persists Channel Editor metadata across scans and feeds manual epg_tvg_id into Stremio /meta & Xtream EPG', async () => {
    const config = loadConfig({ DB_PATH: ':memory:', ENABLE_EPG: 'true' });
    const db = openDatabase(':memory:');
    const repo = new AddonRepository(db, config);
    const xmltv = new XmltvService({ repo, config });
    const dashboardRouter = createDashboardRouter({ repo, scanner: null, config, xmltv });
    const app = createApp({ repo, config, dashboardRouter, xmltv });
    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;

    try {
      const saved = repo.upsertChannelsAndSourcesBatch([
        {
          channelId: 'docsrc_ed1', canonicalKey: 'ed1', displayName: 'Raw Name', groupName: 'Uncategorized', logoUrl: null,
          url: 'http://example.com/ed1.m3u8', originType: 'local_doc', parentSourceId: null, sourceFile: 'tv.txt',
          rawName: 'Raw Name', rawGroup: 'Uncategorized', rawTvgId: null, rawTvgName: null, rawLogo: null, headers: null
        }
      ]);
      db.prepare(`UPDATE sources SET is_active = 1, stage = 'playable', source_type = 'hls' WHERE id = ?`).run(saved[0].sourceId);

      // Edit channel via PUT /api/channels/:id
      const putRes = await fetch(`${base}/api/channels/docsrc_ed1`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Curated News HD',
          group: 'News',
          logo: 'https://cdn.example.com/news.png',
          epgTvgId: 'custom.news.uk'
        })
      });
      assert.equal(putRes.status, 200);

      // Re-upsert same channel (simulating a subsequent scan) -> curated metadata must survive!
      repo.upsertChannelsAndSourcesBatch([
        {
          channelId: 'docsrc_ed1', canonicalKey: 'ed1', displayName: 'Overwritten By Playlist', groupName: 'Noise',
          logoUrl: 'https://other.example/x.png', url: 'http://example.com/ed1.m3u8', originType: 'local_doc',
          parentSourceId: null, sourceFile: 'tv.txt', rawName: 'Raw Name', rawGroup: 'Noise', rawTvgId: null,
          rawTvgName: null, rawLogo: null, headers: null
        }
      ]);
      const chList = repo.queryChannelsPaginated({ page: 1, pageSize: 10 });
      assert.equal(chList.items[0].name, 'Curated News HD');
      assert.equal(chList.items[0].group, 'News');
      assert.equal(chList.items[0].logo, 'https://cdn.example.com/news.png');
      assert.equal(chList.items[0].epgTvgId, 'custom.news.uk');

      // Seed local XMLTV program matching custom.news.uk
      const src = repo.addXmltvSource({ name: 'Test XMLTV', url: 'https://example.com/epg.xml' });
      const now = Date.now();
      repo.replaceXmltvPrograms(src.id, [
        {
          channelKey: 'customnewsuk',
          channelName: 'custom.news.uk',
          title: 'Evening World Report',
          description: 'Live global headlines',
          category: 'News',
          startMs: now - 600000,
          endMs: now + 1800000
        }
      ]);

      // Verify Stremio /meta/tv/:id.json includes local XMLTV Now program
      const metaRes = await (await fetch(`${base}/meta/tv/docsrc_ed1.json`)).json();
      assert.match(metaRes.meta.description || '', /Evening World Report/);

      // Verify Xtream get_short_epg includes local XMLTV Now program
      const xtreamEpg = await (
        await fetch(`${base}/player_api.php?username=local&password=local&action=get_short_epg&stream_id=${saved[0].sourceId}`)
      ).json();
      assert.equal(xtreamEpg.epg_listings.length, 1);
      assert.equal(Buffer.from(xtreamEpg.epg_listings[0].title, 'base64').toString('utf8'), 'Evening World Report');
    } finally {
      server.close();
      db.close();
    }
  });

  it('supports live settings scope/reschedule/reset, bulk sources, custom URL add, XMLTV pause & backups restore', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ops-api-test-'));
    const docDir = path.join(tmpDir, 'doc');
    const dataDir = path.join(tmpDir, 'data');
    const backupsDir = path.join(dataDir, 'backups');
    const workingDir = path.join(docDir, 'working');
    fs.mkdirSync(backupsDir, { recursive: true });
    fs.mkdirSync(workingDir, { recursive: true });
    fs.writeFileSync(path.join(backupsDir, 'tv-2026.bak'), '#EXTM3U\n#EXTINF:-1,Backup Ch\nhttp://example.com/b.m3u8\n');
    fs.writeFileSync(path.join(workingDir, 'clean.m3u'), '#EXTM3U\n');

    let rescheduledCount = 0;
    const config = loadConfig({ DOC_DIR: docDir, DATA_DIR: dataDir, DB_PATH: ':memory:' });
    const db = openDatabase(':memory:');
    const repo = new AddonRepository(db, config);
    const dashboardRouter = createDashboardRouter({
      repo,
      scanner: null,
      config,
      rescheduleScanInterval: () => { rescheduledCount += 1; }
    });
    const app = createApp({ repo, config, dashboardRouter });
    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;

    try {
      // 1. Settings schema scope + scanIntervalMinutes live reschedule + string updateRepo + reset
      const setRes = await fetch(`${base}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scanIntervalMinutes: 30, updateRepo: 'org/custom-repo' })
      });
      assert.equal(setRes.status, 200);
      const setJson = await setRes.json();
      assert.equal(setJson.values.scanIntervalMinutes, 30);
      assert.equal(setJson.values.updateRepo, 'org/custom-repo');
      assert.equal(rescheduledCount, 1);

      const resetRes = await fetch(`${base}/api/settings/reset`, { method: 'POST' });
      assert.equal(resetRes.status, 200);
      assert.equal(fs.existsSync(path.join(dataDir, 'settings.json')), false);

      // 2. Add single custom URL + bulk enable/disable
      const addRes = await fetch(`${base}/api/sources/add`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'My Custom', group: 'Test', url: 'http://example.com/custom.m3u8', probe: false })
      });
      assert.equal(addRes.status, 201);
      const addJson = await addRes.json();
      assert.ok(addJson.source?.id);

      const bulkRes = await fetch(`${base}/api/sources/bulk`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'enable', ids: [addJson.source.id] })
      });
      assert.equal(bulkRes.status, 200);
      assert.equal(repo.getSourceById(addJson.source.id).is_active, 1);

      // 3. XMLTV pause/resume
      const xmlSrc = repo.addXmltvSource({ name: 'Feed A', url: 'https://example.com/a.xml' });
      const patchRes = await fetch(`${base}/api/epg/sources/${xmlSrc.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: false })
      });
      assert.equal(patchRes.status, 200);
      assert.equal((await patchRes.json()).source.enabled, 0);

      // 4. Backups list & restore + working doc delete
      const backupsRes = await (await fetch(`${base}/api/backups`)).json();
      assert.equal(backupsRes.backups.length, 1);
      assert.equal(backupsRes.backups[0].name, 'tv-2026.bak');

      const restoreRes = await fetch(`${base}/api/backups/tv-2026.bak/restore`, { method: 'POST' });
      assert.equal(restoreRes.status, 200);
      assert.match(fs.readFileSync(path.join(docDir, 'tv.txt'), 'utf8'), /Backup Ch/);

      const delWorkRes = await fetch(`${base}/api/working-docs/clean.m3u`, { method: 'DELETE' });
      assert.equal(delWorkRes.status, 200);
      assert.equal(fs.existsSync(path.join(workingDir, 'clean.m3u')), false);
    } finally {
      server.close();
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
