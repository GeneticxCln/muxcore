import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { loadConfig } from '../src/config.js';
import { openDatabase } from '../src/db/database.js';
import { AddonRepository } from '../src/db/repository.js';
import { createDashboardRouter } from '../src/server/dashboardRoutes.js';
import { createApp } from '../src/server/index.js';

describe('Control Center API routes & React SPA integration', () => {
  let tmpDir;
  let db;
  let server;
  let baseUrl;
  let config;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-iptv-cc-'));
    const dataDir = path.join(tmpDir, 'data');
    const docDir = path.join(tmpDir, 'doc');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(docDir, { recursive: true });

    config = loadConfig({
      DB_PATH: ':memory:',
      DATA_DIR: dataDir,
      DOC_DIR: docDir,
      VOD_PORTALS_PATH: path.join(dataDir, 'portals.txt'),
      ADMIN_TOKEN: 'cc-test-token'
    });
    db = openDatabase(':memory:');
    const repo = new AddonRepository(db, config);
    const fakeScanner = {
      getLiveProgress: () => ({ running: false, phase: 'idle' }),
      runScan: async () => ({ scanId: 1, status: 'committed' })
    };

    const dashboardRouter = createDashboardRouter({ repo, scanner: fakeScanner, config });
    const app = createApp({ repo, config, scanner: fakeScanner, dashboardRouter });
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(() => {
    server?.close();
    db?.close();
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const authHeaders = {
    Authorization: 'Bearer cc-test-token',
    'Content-Type': 'application/json'
  };

  it('serves Control Center shell on GET / with manifest link & contract markers', async () => {
    const res = await fetch(`${baseUrl}/`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /manifest\.json/);
    assert.match(html, /id="providersBody"/);
    assert.match(html, /id="expansionBody"/);
  });

  it('returns structured telemetry and topology on GET /api/telemetry/charts', async () => {
    const res = await fetch(`${baseUrl}/api/telemetry/charts`, { headers: authHeaders });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.ok(Array.isArray(data.scanHistory));
    assert.ok(data.funnel && typeof data.funnel.total === 'number');
    assert.ok(data.topology && typeof data.topology.liveChannels === 'number');
  });

  it('streams SSE tick snapshot on GET /api/events', async () => {
    const ctrl = new AbortController();
    const res = await fetch(`${baseUrl}/api/events`, {
      headers: { Authorization: 'Bearer cc-test-token' },
      signal: ctrl.signal
    });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /text\/event-stream/);
    const reader = res.body.getReader();
    const { value } = await reader.read();
    ctrl.abort();
    const chunk = Buffer.from(value).toString('utf8');
    assert.match(chunk, /event: tick/);
    assert.match(chunk, /"counts":/);
  });

  it('reads, validates, and persists runtime settings via GET/PUT /api/settings', async () => {
    const getRes = await fetch(`${baseUrl}/api/settings`, { headers: authHeaders });
    assert.equal(getRes.status, 200);
    const initial = await getRes.json();
    assert.ok(initial.schema.minLiveHeight);

    // Reject without auth
    const unauth = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ minLiveHeight: 720 })
    });
    assert.equal(unauth.status, 401);

    // Save valid settings
    const putRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({
        minLiveHeight: 720,
        relayMaxConcurrent: 12,
        vodIncludeLanguages: ['en', 'us']
      })
    });
    assert.equal(putRes.status, 200);
    const updated = await putRes.json();
    assert.equal(updated.values.minLiveHeight, 720);
    assert.equal(updated.values.relayMaxConcurrent, 12);
    assert.deepEqual(updated.values.vodIncludeLanguages, ['en', 'us']);

    // Verify persisted file
    const savedJson = JSON.parse(fs.readFileSync(path.join(config.dataDir, 'settings.json'), 'utf8'));
    assert.equal(savedJson.minLiveHeight, 720);
  });

  it('coerces boolean settings strictly instead of treating "false" as true', async () => {
    const original = config.autoUpdateInstall;
    const settingsFile = path.join(config.dataDir, 'settings.json');
    try {
      for (const [raw, expected] of [['false', false], ['0', false], [true, true]]) {
        const res = await fetch(`${baseUrl}/api/settings`, {
          method: 'PUT',
          headers: authHeaders,
          body: JSON.stringify({ autoUpdateInstall: raw })
        });
        assert.equal(res.status, 200);
        assert.equal(config.autoUpdateInstall, expected, `input ${JSON.stringify(raw)}`);
        const saved = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
        assert.equal(saved.autoUpdateInstall, expected, `persisted ${JSON.stringify(raw)}`);
      }
    } finally {
      config.autoUpdateInstall = original;
      fs.rmSync(settingsFile, { force: true });
    }
  });

  it('adds, lists (masked), and deletes Xtream VOD portals', async () => {
    const addRes = await fetch(`${baseUrl}/api/portals`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        url: 'http://portal.example:8080/get.php?username=alice&password=secret123&type=m3u_plus',
        probe: false
      })
    });
    assert.equal(addRes.status, 201);
    const added = await addRes.json();
    assert.equal(added.portal.host, 'portal.example:8080');
    assert.doesNotMatch(added.portal.maskedUrl, /secret123/);

    const listRes = await fetch(`${baseUrl}/api/portals`, { headers: authHeaders });
    const listed = await listRes.json();
    assert.equal(listed.portals.length, 1);
    assert.doesNotMatch(listed.portals[0].maskedUrl, /secret123/);

    const delRes = await fetch(`${baseUrl}/api/portals/${encodeURIComponent(added.portal.id)}`, {
      method: 'DELETE',
      headers: authHeaders
    });
    assert.equal(delRes.status, 200);
  });

  it('uploads and deletes doc/ files while rejecting path traversal & README.md deletion', async () => {
    const badExt = await fetch(`${baseUrl}/api/doc/upload`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ filename: 'evil.sh', contentText: 'echo hi' })
    });
    assert.equal(badExt.status, 400);

    const okUp = await fetch(`${baseUrl}/api/doc/upload`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ filename: 'test-list.m3u', contentText: '#EXTM3U\n' })
    });
    assert.equal(okUp.status, 201);
    assert.ok(fs.existsSync(path.join(config.docDir, 'test-list.m3u')));

    const protectReadme = await fetch(`${baseUrl}/api/doc/files/README.md`, {
      method: 'DELETE',
      headers: authHeaders
    });
    assert.equal(protectReadme.status, 400);

    const delOk = await fetch(`${baseUrl}/api/doc/files/test-list.m3u`, {
      method: 'DELETE',
      headers: authHeaders
    });
    assert.equal(delOk.status, 200);
    assert.ok(!fs.existsSync(path.join(config.docDir, 'test-list.m3u')));
  });

  it('enforces strict allowlists on /api/services and /api/play-external', async () => {
    const badUnit = await fetch(`${baseUrl}/api/services/sshd.service/restart`, {
      method: 'POST',
      headers: authHeaders
    });
    assert.equal(badUnit.status, 400);

    const badAction = await fetch(`${baseUrl}/api/services/stremio-doc-addon.service/mask`, {
      method: 'POST',
      headers: authHeaders
    });
    assert.equal(badAction.status, 400);

    const badPlayer = await fetch(`${baseUrl}/api/play-external`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ player: 'bash', kind: 'live', id: '1' })
    });
    assert.equal(badPlayer.status, 400);
  });
});
