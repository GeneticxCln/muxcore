import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { loadConfig } from '../src/config.js';
import { openDatabase } from '../src/db/database.js';
import { AddonRepository } from '../src/db/repository.js';
import { createApp } from '../src/server/index.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));

describe('MuxCore rebrand identity & compatibility', () => {
  let db;
  let server;
  let baseUrl;

  before(async () => {
    const config = loadConfig({ DB_PATH: ':memory:' });
    db = openDatabase(':memory:');
    const repo = new AddonRepository(db, config);
    server = http.createServer(createApp({ repo, config }));
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(() => {
    server?.close();
    db?.close();
  });

  it('serves MuxCore 3.0.0 while keeping the legacy addon id and catalog ids', async () => {
    const res = await fetch(`${baseUrl}/manifest.json`);
    assert.equal(res.status, 200);
    const manifest = await res.json();
    assert.equal(manifest.name, 'MuxCore');
    assert.equal(manifest.version, '3.0.0');
    assert.equal(manifest.id, 'local.doc.iptv.addon');
    assert.ok(manifest.catalogs.some((c) => c.id === 'doc_tv_channels'));
  });

  it('keeps the legacy protocol endpoints reachable', async () => {
    const catalog = await fetch(`${baseUrl}/catalog/tv/doc_tv_channels.json`);
    assert.equal(catalog.status, 200);
    assert.deepEqual(await catalog.json(), { metas: [] });
    assert.equal((await fetch(`${baseUrl}/meta/tv/docsrc_unknown.json`)).status, 200);
    assert.equal((await fetch(`${baseUrl}/stream/tv/docsrc_unknown.json`)).status, 200);
  });

  it('keeps version 3.0.0 in sync across manifests and changelog', () => {
    for (const rel of ['package.json', 'ui/package.json', 'ui/src-tauri/tauri.conf.json']) {
      assert.equal(readJson(rel).version, '3.0.0', rel);
    }
    assert.match(
      fs.readFileSync(path.join(ROOT, 'ui/src-tauri/Cargo.toml'), 'utf8'),
      /^version\s*=\s*"3\.0\.0"/m
    );
    assert.match(fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8'), /^## \[3\.0\.0\]/m);
  });

  it('uses MuxCore defaults while preserving frozen identifiers', () => {
    const cfg = loadConfig({ DB_PATH: ':memory:' });
    assert.equal(cfg.addonName, 'MuxCore');
    assert.equal(cfg.updateRepo, 'GeneticxCln/stremio-doc-iptv-addon');
    assert.equal(cfg.addonId, 'local.doc.iptv.addon');
    assert.equal(cfg.idPrefix, 'docsrc_');
  });

  it('packages and release artifacts use MuxCore names', () => {
    for (const rel of ['scripts/build-release-packages.sh', '.github/workflows/release.yml']) {
      const script = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      assert.match(script, /muxcore-control-center/, rel);
      assert.match(script, /muxcore-\$\{VERSION\}-server\.tar\.zst/, rel);
      assert.doesNotMatch(script, /Doc M3U IPTV|Doc IPTV Control Center/, rel);
      assert.match(script, /muxcore-kodi-plugin\.zip/, rel);
    }
  });

  it('ships the Kodi add-on under a MuxCore zip name while keeping the frozen add-on id', () => {
    const addonXml = fs.readFileSync(path.join(ROOT, 'kodi/plugin.video.doc.iptv/addon.xml'), 'utf8');
    assert.match(addonXml, /<addon id="plugin\.video\.doc\.iptv" name="MuxCore"/);
    assert.match(addonXml, /<source>https:\/\/github\.com\/GeneticxCln\/stremio-doc-iptv-addon<\/source>/);
    assert.match(addonXml, /provider-name="MuxCore"/);
    assert.match(addonXml, /<news lang="en_GB">/);
    const buildScript = fs.readFileSync(path.join(ROOT, 'scripts/build-kodi-zip.js'), 'utf8');
    assert.match(buildScript, /muxcore-kodi-plugin\.zip/);
    assert.match(buildScript, /plugin\.video\.doc\.iptv/);
  });

  it('keeps legacy systemd unit filenames and adds MuxCore aliases', () => {
    const units = fs.readdirSync(path.join(ROOT, 'deploy/systemd'));
    for (const name of [
      'stremio-doc-addon.service.in',
      'stremio-doc-proxy.service.in',
      'stremio-doc-tunnel.service.in'
    ]) {
      assert.ok(units.includes(name), name);
    }
    const addon = fs.readFileSync(path.join(ROOT, 'deploy/systemd/stremio-doc-addon.service.in'), 'utf8');
    assert.match(addon, /Alias=muxcore-addon\.service/);
  });
});
