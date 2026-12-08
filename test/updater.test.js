import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { AutoUpdater, compareSemver, parseSha256Sums } from '../src/updater.js';

describe('GitHub Releases Auto-Updater (semver, SHA-256 verification & safe apply)', () => {
  it('compares semver versions and parses SHA256SUMS accurately', () => {
    assert.ok(compareSemver('v2.1.0', '2.0.0') > 0);
    assert.ok(compareSemver('2.0.10', '2.0.2') > 0);
    assert.equal(compareSemver('v2.0.0', '2.0.0'), 0);
    assert.ok(compareSemver('1.9.9', '2.0.0') < 0);

    const map = parseSha256Sums(
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa  app-2.1.0-server.tar.zst\n' +
      'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb *checksum-star.bin\n'
    );
    assert.equal(map.get('app-2.1.0-server.tar.zst'), 'a'.repeat(64));
    assert.equal(map.get('checksum-star.bin'), 'b'.repeat(64));
  });

  it('rejects tampered archive when SHA-256 does not match SHA256SUMS.txt', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'updater-badsha-'));
    try {
      const fakeArchive = Buffer.from('tampered-content');
      const fakeFetch = async (url) => {
        if (url.includes('api.github.com')) {
          return new Response(
            JSON.stringify({
              tag_name: 'v2.1.0',
              name: 'v2.1.0',
              body: 'Release notes',
              html_url: 'https://github.com/GeneticxCln/stremio-doc-iptv-addon/releases/tag/v2.1.0',
              assets: [
                {
                  name: 'SHA256SUMS.txt',
                  size: 100,
                  browser_download_url: 'https://github.com/GeneticxCln/stremio-doc-iptv-addon/releases/download/v2.1.0/SHA256SUMS.txt'
                },
                {
                  name: 'stremio-doc-iptv-addon-2.1.0-server.tar.zst',
                  size: fakeArchive.length,
                  browser_download_url: 'https://github.com/GeneticxCln/stremio-doc-iptv-addon/releases/download/v2.1.0/stremio-doc-iptv-addon-2.1.0-server.tar.zst'
                }
              ]
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        if (url.endsWith('SHA256SUMS.txt')) {
          return new Response(`${'0'.repeat(64)}  stremio-doc-iptv-addon-2.1.0-server.tar.zst\n`, { status: 200 });
        }
        return new Response(fakeArchive, { status: 200 });
      };

      const updater = new AutoUpdater({
        config: { rootDir: tmpDir, addonVersion: '2.0.0', autoUpdateEnabled: true, autoUpdateInstall: false },
        fetchImpl: fakeFetch
      });

      const status = await updater.checkForUpdates();
      assert.equal(status.updateAvailable, true);
      assert.equal(status.latestVersion, '2.1.0');

      await assert.rejects(() => updater.applyUpdate({ skipRestart: true }), /SHA-256 mismatch/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('downloads, verifies SHA-256, and applies a valid server.tar.zst without touching data/', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'updater-ok-'));
    const pkgSrc = path.join(tmpDir, 'build-src');
    const installRoot = path.join(tmpDir, 'install-root');

    try {
      // Seed existing installation with private data/ file
      fs.mkdirSync(path.join(installRoot, 'src'), { recursive: true });
      fs.mkdirSync(path.join(installRoot, 'data'), { recursive: true });
      fs.writeFileSync(path.join(installRoot, 'package.json'), JSON.stringify({ name: 'demo', version: '2.0.0', dependencies: {} }));
      fs.writeFileSync(path.join(installRoot, 'src', 'hello.txt'), 'old');
      fs.writeFileSync(path.join(installRoot, 'data', 'secret.txt'), 'keep-me');

      // Create genuine .tar.zst release archive for v2.1.0
      fs.mkdirSync(path.join(pkgSrc, 'src'), { recursive: true });
      fs.writeFileSync(path.join(pkgSrc, 'package.json'), JSON.stringify({ name: 'demo', version: '2.1.0', dependencies: {} }));
      fs.writeFileSync(path.join(pkgSrc, 'src', 'hello.txt'), 'updated-v2.1.0');

      const archiveName = 'stremio-doc-iptv-addon-2.1.0-server.tar.zst';
      const archivePath = path.join(tmpDir, archiveName);
      execFileSync('tar', ['--zstd', '-cf', archivePath, '-C', pkgSrc, 'package.json', 'src']);
      const archiveBuf = fs.readFileSync(archivePath);
      const archiveSha = crypto.createHash('sha256').update(archiveBuf).digest('hex');

      const fakeFetch = async (url) => {
        if (url.includes('api.github.com')) {
          return new Response(
            JSON.stringify({
              tag_name: 'v2.1.0',
              name: 'v2.1.0',
              body: 'New features',
              html_url: 'https://github.com/GeneticxCln/stremio-doc-iptv-addon/releases/tag/v2.1.0',
              assets: [
                {
                  name: 'SHA256SUMS.txt',
                  size: 100,
                  browser_download_url: 'https://github.com/GeneticxCln/stremio-doc-iptv-addon/releases/download/v2.1.0/SHA256SUMS.txt'
                },
                {
                  name: archiveName,
                  size: archiveBuf.length,
                  browser_download_url: `https://github.com/GeneticxCln/stremio-doc-iptv-addon/releases/download/v2.1.0/${archiveName}`
                }
              ]
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        if (url.endsWith('SHA256SUMS.txt')) {
          return new Response(`${archiveSha}  ${archiveName}\n`, { status: 200 });
        }
        return new Response(archiveBuf, { status: 200 });
      };

      const updater = new AutoUpdater({
        config: { rootDir: installRoot, addonVersion: '2.0.0', autoUpdateEnabled: true, autoUpdateInstall: false },
        fetchImpl: fakeFetch
      });

      const res = await updater.applyUpdate({ skipRestart: true });
      assert.equal(res.ok, true);
      assert.equal(res.version, '2.1.0');
      assert.equal(fs.readFileSync(path.join(installRoot, 'src', 'hello.txt'), 'utf8'), 'updated-v2.1.0');
      assert.equal(fs.readFileSync(path.join(installRoot, 'data', 'secret.txt'), 'utf8'), 'keep-me');
      assert.equal(updater.getStatus().updateAvailable, false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
