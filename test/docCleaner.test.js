import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { loadConfig } from '../src/config.js';
import { openDatabase } from '../src/db/database.js';
import { AddonRepository } from '../src/db/repository.js';
import {
  buildWorkingDocFilename,
  generateWorkingDocsFromDb,
  scanDocToWorkingFile
} from '../src/docCleaner.js';
import { createDashboardRouter } from '../src/server/dashboardRoutes.js';
import { createApp } from '../src/server/index.js';
import { killAllPlaybackChildren } from '../src/checker/playbackStage.js';
import { closePinnedAgent } from '../src/security/ssrf.js';

describe('Scan Doc -> Generate Working Links Doc', () => {
  let tmpDir;
  let mediaServer;
  let mediaBase;
  let tsBuf;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-cleaner-test-'));
    const sampleFile = path.join(tmpDir, 'sample.ts');
    execFileSync('ffmpeg', [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'testsrc=duration=1.5:size=1280x720:rate=15',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.5',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '64k',
      '-f', 'mpegts', sampleFile
    ]);
    tsBuf = fs.readFileSync(sampleFile);

    mediaServer = http.createServer((req, res) => {
      if (req.url === '/good-hd.ts') {
        res.writeHead(200, { 'Content-Type': 'video/mp2t' });
        res.end(tsBuf);
        return;
      }
      if (req.url === '/fake-html.ts') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html><body>Not a stream</body></html>');
        return;
      }
      res.writeHead(404);
      res.end('Not found');
    });
    await new Promise((r) => mediaServer.listen(0, '127.0.0.1', r));
    mediaBase = `http://127.0.0.1:${mediaServer.address().port}`;
  });

  after(async () => {
    killAllPlaybackChildren();
    mediaServer?.close();
    await closePinnedAgent();
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('sanitizes working doc filenames without double-suffixing', () => {
    assert.equal(buildWorkingDocFilename('my raw dump.txt', 'm3u'), 'my-raw-dump-working.m3u');
    assert.equal(buildWorkingDocFilename('../../weird/sports-working.m3u', 'txt'), 'sports-working.txt');
    assert.equal(buildWorkingDocFilename('channels.docx', 'm3u'), 'channels-working.m3u');
  });

  it('scans a doc with mixed working & broken links and writes a clean working doc (.m3u and .txt) without modifying the original', async () => {
    const docDir = path.join(tmpDir, 'doc1');
    const dataDir = path.join(tmpDir, 'data1');
    fs.mkdirSync(docDir, { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });

    const inputPath = path.join(docDir, 'big-dump.txt');
    const originalContent = [
      `Sports | Good Sports HD | ${mediaBase}/good-hd.ts`,
      `Sports | Dead Link | ${mediaBase}/dead-404.ts`,
      `News | Fake HTML Page | ${mediaBase}/fake-html.ts`
    ].join('\n') + '\n';
    fs.writeFileSync(inputPath, originalContent, 'utf8');

    const config = loadConfig({
      DOC_DIR: docDir,
      DATA_DIR: dataDir,
      DB_PATH: ':memory:',
      TRUSTED_PRIVATE_CIDRS: '127.0.0.1/32',
      MIN_LIVE_HEIGHT: '720'
    });

    // Generate M3U working doc
    const m3uRes = await scanDocToWorkingFile({ inputPath, config, format: 'm3u' });
    assert.equal(m3uRes.written, true);
    assert.equal(m3uRes.parsedLinks, 3);
    assert.equal(m3uRes.workingStreams, 1);
    assert.equal(m3uRes.workingChannels, 1);
    assert.equal(m3uRes.deadOrRejected, 2);
    assert.equal(m3uRes.outputFile, 'big-dump-working.m3u');

    const m3uOut = fs.readFileSync(m3uRes.outputPath, 'utf8');
    assert.match(m3uOut, /^#EXTM3U/);
    assert.match(m3uOut, /Good Sports HD/);
    assert.match(m3uOut, /\/good-hd\.ts/);
    assert.doesNotMatch(m3uOut, /dead-404\.ts/);
    assert.doesNotMatch(m3uOut, /fake-html\.ts/);

    // Original input file must remain completely untouched
    assert.equal(fs.readFileSync(inputPath, 'utf8'), originalContent);

    // Generate plain-text working doc
    const txtRes = await scanDocToWorkingFile({ inputPath, config, format: 'txt' });
    assert.equal(txtRes.written, true);
    assert.equal(txtRes.outputFile, 'big-dump-working.txt');
    const txtOut = fs.readFileSync(txtRes.outputPath, 'utf8');
    assert.match(txtOut, /Sports \| Good Sports HD \| http:\/\/127\.0\.0\.1:\d+\/good-hd\.ts/);
    assert.doesNotMatch(txtOut, /dead-404\.ts/);
  });

  it('attributes remote-expanded streams back to their root local doc file when generating working docs from SQLite', () => {
    const docDir = path.join(tmpDir, 'doc2');
    const dataDir = path.join(tmpDir, 'data2');
    fs.mkdirSync(docDir, { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });

    const config = loadConfig({ DOC_DIR: docDir, DATA_DIR: dataDir, DB_PATH: ':memory:' });
    const db = openDatabase(':memory:');
    const repo = new AddonRepository(db, config);

    try {
      const [parent] = repo.upsertChannelsAndSourcesBatch([
        {
          channelId: 'docsrc_pl', canonicalKey: 'pl:1', displayName: 'Remote PL', groupName: 'Lists',
          logoUrl: null, url: 'https://portal.example/list.m3u',
          originType: 'local_doc', parentSourceId: null, sourceFile: 'my-portals.docx',
          rawName: 'Remote PL', rawGroup: 'Lists', rawTvgId: null, rawTvgName: null, rawLogo: null, headers: null
        }
      ]);
      db.prepare(`UPDATE sources SET stage = 'valid_playlist', source_type = 'iptv_playlist', is_active = 0 WHERE id = ?`).run(parent.sourceId);

      const [child] = repo.upsertChannelsAndSourcesBatch([
        {
          channelId: 'docsrc_ch', canonicalKey: 'tvg:bbc', displayName: 'BBC One', groupName: 'UK',
          logoUrl: null, url: 'https://cdn.example/bbc.ts',
          originType: 'remote_m3u', parentSourceId: parent.sourceId, sourceFile: null,
          rawName: 'BBC One HD', rawGroup: 'UK', rawTvgId: 'bbc', rawTvgName: 'BBC One', rawLogo: null, headers: null
        }
      ]);
      db.prepare(`UPDATE sources SET stage = 'playable', source_type = 'direct_media', is_active = 1, video_codec = 'h264', resolution = '1080p' WHERE id = ?`).run(child.sourceId);

      const res = generateWorkingDocsFromDb({ db, config });
      assert.equal(res.generated.length, 1);
      assert.equal(res.generated[0].sourceFile, 'my-portals.docx');
      assert.equal(res.generated[0].outputFile, 'my-portals-working.m3u');
      assert.equal(res.generated[0].streams, 1);

      const content = fs.readFileSync(res.generated[0].outputPath, 'utf8');
      assert.match(content, /BBC One HD/);
      assert.match(content, /https:\/\/cdn\.example\/bbc\.ts/);
    } finally {
      db.close();
    }
  });

  it('exposes protected POST /api/doc/scan-to-working and safe download endpoints on the dashboard router', async () => {
    const docDir = path.join(tmpDir, 'doc3');
    const dataDir = path.join(tmpDir, 'data3');
    fs.mkdirSync(docDir, { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });

    const TOKEN = 'clean-secret';
    const config = loadConfig({
      DOC_DIR: docDir,
      DATA_DIR: dataDir,
      DB_PATH: ':memory:',
      ADMIN_TOKEN: TOKEN,
      TRUSTED_PRIVATE_CIDRS: '127.0.0.1/32'
    });
    const db = openDatabase(':memory:');
    const repo = new AddonRepository(db, config);
    const dashboardRouter = createDashboardRouter({ repo, scanner: null, config });
    const app = createApp({ repo, config, dashboardRouter });
    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    try {
      // Unauthorized -> 401
      const unauth = await fetch(`${baseUrl}/api/doc/scan-to-working`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename: 'pasted.txt', contentText: `${mediaBase}/good-hd.ts` })
      });
      assert.equal(unauth.status, 401);

      // Authorized scan of pasted links
      const startRes = await fetch(`${baseUrl}/api/doc/scan-to-working`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Admin-Token': TOKEN },
        body: JSON.stringify({
          filename: 'my-batch.txt',
          contentText: `Live | Working Stream | ${mediaBase}/good-hd.ts\nLive | Broken | ${mediaBase}/nope.ts\n`,
          format: 'm3u'
        })
      });
      assert.equal(startRes.status, 202);

      // Wait for async job to complete
      let jobState = null;
      for (let i = 0; i < 40; i += 1) {
        const st = await (await fetch(`${baseUrl}/api/working-docs`)).json();
        if (!st.job.running) {
          jobState = st;
          break;
        }
        await new Promise((r) => setTimeout(r, 150));
      }
      assert.ok(jobState && jobState.job.lastResult?.written, 'Working doc job should succeed');
      assert.equal(jobState.job.lastResult.outputFile, 'my-batch-working.m3u');
      assert.equal(jobState.files.some((f) => f.name === 'my-batch-working.m3u'), true);

      // Download generated file
      const dl = await fetch(`${baseUrl}/api/working-docs/my-batch-working.m3u/download`);
      assert.equal(dl.status, 200);
      const body = await dl.text();
      assert.match(body, /good-hd\.ts/);
      assert.doesNotMatch(body, /nope\.ts/);

      // Path traversal rejected
      const badDl = await fetch(`${baseUrl}/api/working-docs/..%2F..%2Fetc%2Fpasswd/download`);
      assert.equal(badDl.status, 400);
    } finally {
      server.close();
      db.close();
    }
  });
});
