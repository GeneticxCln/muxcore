import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.js';
import { openDatabase } from '../src/db/database.js';
import { regenerateDoc } from '../src/docRegenerator.js';
import { parseIptvM3u } from '../src/parsers/m3uParser.js';

const NOW = '2026-12-07T10:00:00.000Z';
const PROJECT_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

function makeContext() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-regen-test-'));
  const config = loadConfig({
    DOC_DIR: path.join(root, 'doc'),
    DATA_DIR: path.join(root, 'data'),
    DB_PATH: path.join(root, 'test.sqlite')
  });
  fs.mkdirSync(config.docDir, { recursive: true });
  const db = openDatabase(config.dbPath);

  return {
    root,
    config,
    db,
    cleanup() {
      db.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  };
}

function addChannel(db, channelId, displayName, groupName = 'Test') {
  db.prepare(`
    INSERT OR IGNORE INTO channels
      (id, canonical_key, display_name, group_name, logo_url, created_at, updated_at)
    VALUES (?, ?, ?, ?, NULL, ?, ?)
  `).run(channelId, `test:${channelId}`, displayName, groupName, NOW, NOW);
}

function addSource(db, {
  url,
  channelId,
  channelName = channelId,
  groupName = 'Test',
  originType = 'local_doc',
  parentSourceId = null,
  sourceType = 'direct_media',
  stage = 'playable',
  isActive = 1,
  presentInDoc = 1,
  latencyMs = 100,
  resolution = '720p',
  failures = 0
}) {
  addChannel(db, channelId, channelName, groupName);
  const row = db.prepare(`
    INSERT INTO sources (
      channel_id, url, origin_type, parent_source_id, raw_name, raw_group,
      source_type, stage, is_active, present_in_doc, latency_ms, resolution,
      consecutive_failures, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    RETURNING id
  `).get(
    channelId,
    url,
    originType,
    parentSourceId,
    channelName,
    groupName,
    sourceType,
    stage,
    isActive,
    presentInDoc,
    latencyMs,
    resolution,
    failures,
    NOW,
    NOW
  );
  return { id: row.id, url };
}

function addScan(db, { status = 'committed', docSnapshotComplete = 1 } = {}) {
  const finishedAt = status === 'running' ? null : NOW;
  const row = db.prepare(`
    INSERT INTO scans (trigger, started_at, finished_at, status, doc_snapshot_complete)
    VALUES ('manual', ?, ?, ?, ?)
    RETURNING id
  `).get(NOW, finishedAt, status, docSnapshotComplete);
  return row.id;
}

function parseUrls(filePath) {
  return parseIptvM3u(fs.readFileSync(filePath, 'utf8'))
    .map((entry) => entry.url)
    .sort();
}

describe('doc regeneration selection & safety guards', () => {
  it('exports only active playable current-doc streams and backs up the old file', () => {
    const ctx = makeContext();
    try {
      const { db, config } = ctx;

      const portal = addSource(db, {
        url: 'https://portal.example/get.php?username=u&password=p&type=m3u_plus',
        channelId: 'portal', channelName: 'Portal',
        sourceType: 'iptv_playlist', stage: 'valid_playlist', isActive: 0
      });
      const remote = addSource(db, {
        url: 'https://cdn.example/live/current.ts',
        channelId: 'remote', channelName: 'Current Remote',
        originType: 'remote_m3u', parentSourceId: portal.id
      });
      const direct = addSource(db, {
        url: 'https://cdn.example/live/direct.ts',
        channelId: 'direct', channelName: 'Current Direct'
      });

      // A portal that is no longer present in the doc must not contribute children.
      const legacyPortal = addSource(db, {
        url: 'https://legacy.example/get.php?username=old&password=old',
        channelId: 'legacy_portal', channelName: 'Legacy Portal',
        sourceType: 'iptv_playlist', stage: 'valid_playlist', isActive: 0, presentInDoc: 0
      });
      addSource(db, {
        url: 'https://legacy.example/live/old.ts',
        channelId: 'legacy_remote', channelName: 'Legacy Remote',
        originType: 'remote_m3u', parentSourceId: legacyPortal.id
      });
      addSource(db, {
        url: 'https://legacy.example/live/old-direct.ts',
        channelId: 'legacy_local', channelName: 'Legacy Local',
        presentInDoc: 0
      });

      // Playlist-shaped endpoints are never valid individual output entries.
      addSource(db, {
        url: 'https://portal.example/get.php?username=u&password=p&output=ts',
        channelId: 'portal_like', channelName: 'Portal-Like'
      });
      // Non-playable stages are excluded even if they are still marked active.
      addSource(db, {
        url: 'https://cdn.example/live/unverified.ts',
        channelId: 'unverified', channelName: 'Unverified',
        stage: 'valid_media'
      });
      addSource(db, {
        url: 'https://cdn.example/live/dead.ts',
        channelId: 'dead', channelName: 'Dead',
        stage: 'dead'
      });

      const scanId = addScan(db);
      const sentinel = '#EXTM3U\n#EXTINF:-1,Old\nhttps://old.example/old.ts\n';
      const docPath = path.join(config.docDir, 'tv.txt');
      fs.writeFileSync(docPath, sentinel);

      const summary = regenerateDoc({ db, config });

      assert.equal(summary.scan, scanId);
      assert.equal(summary.streamUrls, 2);
      assert.equal(summary.channels, 2);
      assert.equal(summary.excludedPortalUrls, 1);
      assert.deepEqual(parseUrls(docPath), [direct.url, remote.url].sort());

      assert.ok(summary.backup, 'expected the previous file to be backed up');
      assert.equal(fs.readFileSync(summary.backup, 'utf8'), sentinel);
    } finally {
      ctx.cleanup();
    }
  });

  it('keeps the highest-resolution, lowest-latency source in one-per-channel mode', () => {
    const ctx = makeContext();
    try {
      const { db, config } = ctx;

      addSource(db, {
        url: 'https://cdn.example/sports/720.ts',
        channelId: 'sports', channelName: 'Sports',
        resolution: '720p', latencyMs: 5
      });
      addSource(db, {
        url: 'https://cdn.example/sports/1080-slow.ts',
        channelId: 'sports', channelName: 'Sports',
        resolution: '1080p', latencyMs: 500
      });
      addSource(db, {
        url: 'https://cdn.example/sports/1080-fast.ts',
        channelId: 'sports', channelName: 'Sports',
        resolution: '1080p', latencyMs: 50
      });
      addSource(db, {
        url: 'https://cdn.example/news/1080.ts',
        channelId: 'news', channelName: 'News',
        resolution: '1080p', latencyMs: 100
      });

      addScan(db);
      const allPath = path.join(ctx.root, 'all.m3u');
      const bestPath = path.join(ctx.root, 'best.m3u');

      const all = regenerateDoc({ db, config, outputPath: allPath });
      assert.equal(all.streamUrls, 4);
      assert.equal(parseUrls(allPath).length, 4);

      const best = regenerateDoc({ db, config, outputPath: bestPath, onePerChannel: true });
      assert.equal(best.streamUrls, 2);
      assert.equal(best.channels, 2);
      assert.deepEqual(parseUrls(bestPath), [
        'https://cdn.example/news/1080.ts',
        'https://cdn.example/sports/1080-fast.ts'
      ].sort());
    } finally {
      ctx.cleanup();
    }
  });

  it('refuses to run when no scans exist', () => {
    const ctx = makeContext();
    try {
      assert.throws(
        () => regenerateDoc({ db: ctx.db, config: ctx.config }),
        /No scans found/
      );
    } finally {
      ctx.cleanup();
    }
  });

  it('refuses to run while a scan is running', () => {
    const ctx = makeContext();
    try {
      addScan(ctx.db, { status: 'running', docSnapshotComplete: 0 });
      assert.throws(
        () => regenerateDoc({ db: ctx.db, config: ctx.config }),
        /wait for it to finish/
      );
    } finally {
      ctx.cleanup();
    }
  });

  it('requires a committed scan with a complete doc snapshot', () => {
    const interrupted = makeContext();
    try {
      addScan(interrupted.db, { status: 'interrupted', docSnapshotComplete: 0 });
      assert.throws(
        () => regenerateDoc({ db: interrupted.db, config: interrupted.config }),
        /No committed scan/
      );
    } finally {
      interrupted.cleanup();
    }

    const incomplete = makeContext();
    try {
      addScan(incomplete.db, { docSnapshotComplete: 0 });
      assert.throws(
        () => regenerateDoc({ db: incomplete.db, config: incomplete.config }),
        /did not complete a full doc snapshot/
      );
    } finally {
      incomplete.cleanup();
    }
  });

  it('ignores a newer interrupted scan and uses the latest committed scan', () => {
    const ctx = makeContext();
    try {
      const { db, config } = ctx;
      const committedId = addScan(db);
      const interruptedId = addScan(db, { status: 'interrupted', docSnapshotComplete: 0 });
      addSource(db, {
        url: 'https://cdn.example/live/recovered.ts',
        channelId: 'recovered', channelName: 'Recovered'
      });

      const summary = regenerateDoc({ db, config });
      assert.equal(summary.scan, committedId);
      assert.deepEqual(summary.skippedNewerScan, { id: interruptedId, status: 'interrupted' });
      assert.deepEqual(parseUrls(path.join(config.docDir, 'tv.txt')), ['https://cdn.example/live/recovered.ts']);
    } finally {
      ctx.cleanup();
    }
  });

  it('refuses to overwrite the doc when no individual streams are usable', () => {
    const ctx = makeContext();
    try {
      const { db, config } = ctx;
      addScan(db);
      addSource(db, {
        url: 'https://portal.example/get.php?username=u&password=p&type=m3u_plus',
        channelId: 'only_portal', channelName: 'Only Portal'
      });

      const docPath = path.join(config.docDir, 'tv.txt');
      const sentinel = '#EXTM3U\n#EXTINF:-1,Keep Me\nhttps://keep.example/keep.ts\n';
      fs.writeFileSync(docPath, sentinel);

      assert.throws(
        () => regenerateDoc({ db, config }),
        /No active playable individual streams/
      );
      assert.equal(fs.readFileSync(docPath, 'utf8'), sentinel);
    } finally {
      ctx.cleanup();
    }
  });

  it('CLI --dry-run reports the selection without writing the doc', () => {
    const ctx = makeContext();
    try {
      const { db, config } = ctx;
      addScan(db);
      addSource(db, {
        url: 'https://cdn.example/live/cli.ts',
        channelId: 'cli', channelName: 'CLI Channel'
      });

      const scriptPath = path.join(PROJECT_ROOT, 'scripts/regenerate-doc.js');
      const stdout = execFileSync(process.execPath, [scriptPath, '--dry-run'], {
        cwd: PROJECT_ROOT,
        encoding: 'utf8',
        env: {
          ...process.env,
          DOC_DIR: config.docDir,
          DATA_DIR: config.dataDir,
          DB_PATH: config.dbPath
        }
      });
      const summary = JSON.parse(stdout);

      assert.equal(summary.dryRun, true);
      assert.equal(summary.scan, 1);
      assert.equal(summary.mode, 'all-playable');
      assert.equal(summary.streamUrls, 1);
      assert.equal(fs.existsSync(path.join(config.docDir, 'tv.txt')), false);
    } finally {
      ctx.cleanup();
    }
  });
});
