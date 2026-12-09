import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { AutoUpdater, compareSemver, detectSystemDesktopPackage, parseSha256Sums } from '../src/updater.js';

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

  it('detectSystemDesktopPackage parses pacman, dpkg, and rpm versions cleanly', async () => {
    const pac = await detectSystemDesktopPackage({
      existsImpl: () => true,
      execImpl: async (cmd) => {
        if (cmd === 'pacman') return { stdout: 'doc-iptv-control-center 2.4.2-1\n' };
        throw new Error('not found');
      }
    });
    assert.equal(pac.installed, true);
    assert.equal(pac.manager, 'pacman');
    assert.equal(pac.version, '2.4.2');

    const deb = await detectSystemDesktopPackage({
      existsImpl: () => true,
      execImpl: async (cmd) => {
        if (cmd === 'dpkg-query') return { stdout: '2.4.2-1' };
        throw new Error('not found');
      }
    });
    assert.equal(deb.manager, 'apt');
    assert.equal(deb.version, '2.4.2');

    const none = await detectSystemDesktopPackage({ existsImpl: () => false });
    assert.equal(none.installed, false);
    assert.equal(none.version, null);
  });

  it('detects outdated desktop app even when server is already on latest and upgrades via pkexec or exposes manual command', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'updater-desktop-'));
    try {
      const pkgBytes = Buffer.from('fake-verified-arch-pkg-payload');
      const pkgName = 'doc-iptv-control-center-2.4.4-1-x86_64.pkg.tar.zst';
      const pkgSha = crypto.createHash('sha256').update(pkgBytes).digest('hex');

      const fakeFetch = async (url) => {
        if (url.includes('api.github.com')) {
          return new Response(
            JSON.stringify({
              tag_name: 'v2.4.4',
              name: 'v2.4.4',
              body: 'Desktop fix',
              html_url: 'https://github.com/GeneticxCln/stremio-doc-iptv-addon/releases/tag/v2.4.4',
              assets: [
                {
                  name: 'SHA256SUMS.txt',
                  size: 128,
                  browser_download_url: 'https://github.com/GeneticxCln/stremio-doc-iptv-addon/releases/download/v2.4.4/SHA256SUMS.txt'
                },
                {
                  name: pkgName,
                  size: pkgBytes.length,
                  browser_download_url: `https://github.com/GeneticxCln/stremio-doc-iptv-addon/releases/download/v2.4.4/${pkgName}`
                }
              ]
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        if (url.endsWith('SHA256SUMS.txt')) {
          return new Response(`${pkgSha}  ${pkgName}\n`, { status: 200 });
        }
        return new Response(pkgBytes, { status: 200 });
      };

      // Case 1: pkexec succeeds -> desktop package upgraded from 2.4.2 -> 2.4.4
      let installedPkgVer = '2.4.2';
      let pkexecCalledWith = null;
      const updaterOk = new AutoUpdater({
        config: { rootDir: tmpDir, dataDir: path.join(tmpDir, 'data'), addonVersion: '2.4.4' },
        fetchImpl: fakeFetch,
        detectDesktopPkg: async () => ({
          installed: true,
          manager: 'pacman',
          version: installedPkgVer,
          rawVersion: `${installedPkgVer}-1`,
          binaryPath: '/usr/bin/doc-iptv-control-center'
        }),
        execImpl: async (cmd, args) => {
          if (cmd === 'pkexec') {
            pkexecCalledWith = args;
            installedPkgVer = '2.4.4';
            return { stdout: '' };
          }
          throw new Error(`Unexpected command ${cmd}`);
        }
      });

      const status = await updaterOk.checkForUpdates({ desktopVersion: '2.4.2' });
      assert.equal(status.serverUpdateAvailable, false);
      assert.equal(status.desktopUpdateAvailable, true);
      assert.equal(status.updateAvailable, true);
      assert.equal(status.desktopVersion, '2.4.2');

      const applyRes = await updaterOk.applyUpdate({ skipRestart: true });
      assert.equal(applyRes.updatedServer, false);
      assert.equal(applyRes.updatedDesktop, true);
      assert.equal(pkexecCalledWith[0], 'pacman');
      assert.equal(pkexecCalledWith[1], '-U');
      assert.equal(updaterOk.getStatus().desktopRestartRequired, true);
      assert.equal(updaterOk.getStatus().manualInstallCommand, null);

      // Case 2: pkexec cancelled -> verified package saved & manualInstallCommand exposed, updateAvailable stays true
      const updaterManual = new AutoUpdater({
        config: { rootDir: tmpDir, dataDir: path.join(tmpDir, 'data2'), addonVersion: '2.4.4' },
        fetchImpl: fakeFetch,
        detectDesktopPkg: async () => ({
          installed: true,
          manager: 'pacman',
          version: '2.4.2',
          rawVersion: '2.4.2-1',
          binaryPath: '/usr/bin/doc-iptv-control-center'
        }),
        execImpl: async (cmd) => {
          if (cmd === 'pkexec') throw new Error('Request dismissed');
          throw new Error(`Unexpected command ${cmd}`);
        }
      });

      await updaterManual.checkForUpdates();
      const manualRes = await updaterManual.applyUpdate({ skipRestart: true });
      assert.match(manualRes.manualInstallCommand || '', /sudo pacman -U '.*doc-iptv-control-center-2\.4\.4-1-x86_64\.pkg\.tar\.zst'/);
      assert.equal(updaterManual.getStatus().desktopUpdateAvailable, true);
      assert.equal(updaterManual.getStatus().updateAvailable, true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('releases the update lock when temp directory creation fails', async () => {
    const updater = new AutoUpdater({
      config: { rootDir: os.tmpdir(), addonVersion: '2.5.0', autoUpdateEnabled: false }
    });
    mock.method(fs, 'mkdtempSync', () => {
      throw new Error('ENOSPC: no space left on device');
    });
    try {
      await assert.rejects(() => updater.applyUpdate({ skipRestart: true }), /ENOSPC/);
      assert.equal(updater.getStatus().updating, false);
      await assert.rejects(
        () => updater.applyUpdate({ skipRestart: true }),
        /ENOSPC/,
        'lock must not survive a failed temp-dir creation'
      );
    } finally {
      mock.restoreAll();
    }
  });
});
