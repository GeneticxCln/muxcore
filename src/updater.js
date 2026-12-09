import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const DEFAULT_REPO = 'GeneticxCln/stremio-doc-iptv-addon';
const ALLOWED_DOWNLOAD_HOSTS = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'api.github.com'
]);

export function normalizeVersion(v) {
  return String(v || '0.0.0').trim().replace(/^v/i, '');
}

/**
 * Compare two semver strings (returns >0 if a > b, <0 if a < b, 0 if equal).
 */
export function compareSemver(a, b) {
  const [aBase, aPre = ''] = normalizeVersion(a).split('-');
  const [bBase, bPre = ''] = normalizeVersion(b).split('-');
  const pa = aBase.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = bBase.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  // Stable release > prerelease of same base version (e.g. 2.4.0 > 2.4.0-rc.1)
  if (!aPre && bPre) return 1;
  if (aPre && !bPre) return -1;
  return aPre.localeCompare(bPre);
}

export function parseSha256Sums(text) {
  const map = new Map();
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = line.trim().match(/^([a-f0-9]{64})\s+\*?(.+)$/i);
    if (m) map.set(m[2].trim(), m[1].toLowerCase());
  }
  return map;
}

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex').toLowerCase();
}

function assertAllowedDownloadUrl(rawUrl) {
  const u = new URL(rawUrl);
  if (u.protocol !== 'https:') throw new Error(`Refusing non-HTTPS download URL: ${u.protocol}`);
  if (!ALLOWED_DOWNLOAD_HOSTS.has(u.hostname)) {
    throw new Error(`Refusing download from untrusted host: ${u.hostname}`);
  }
  return u.toString();
}

export class AutoUpdater {
  constructor({ config, logActivity = null, fetchImpl = globalThis.fetch }) {
    this.config = config;
    this.logActivity = logActivity;
    this.fetchImpl = fetchImpl;
    this.timer = null;
    this._checkPromise = null;

    this.state = {
      currentVersion: normalizeVersion(config.addonVersion || '2.4.2'),
      latestVersion: null,
      updateAvailable: false,
      releaseTag: null,
      releaseName: null,
      releaseNotes: '',
      releaseUrl: null,
      publishedAt: null,
      assets: [],
      lastCheckedAt: null,
      checking: false,
      updating: false,
      progress: null,
      appliedVersion: null,
      restartRequired: false,
      error: null,
      logs: []
    };
  }

  get repo() {
    const raw = String(this.config.updateRepo || DEFAULT_REPO).trim();
    return /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(raw) ? raw : DEFAULT_REPO;
  }

  _log(msg, level = 'info') {
    const line = `[${new Date().toISOString().slice(11, 19)}] ${msg}`;
    this.state.logs.push(line);
    if (this.state.logs.length > 100) this.state.logs.shift();
    try {
      this.logActivity?.(msg, level);
    } catch {
      // ignore
    }
  }

  getStatus() {
    return {
      ...this.state,
      repo: this.repo,
      settings: {
        autoUpdateEnabled: Boolean(this.config.autoUpdateEnabled),
        autoUpdateInstall: Boolean(this.config.autoUpdateInstall),
        autoUpdateIntervalHours: Number(this.config.autoUpdateIntervalHours) || 6
      }
    };
  }

  getCompactTick() {
    return {
      currentVersion: this.state.currentVersion,
      latestVersion: this.state.latestVersion,
      updateAvailable: this.state.updateAvailable,
      releaseTag: this.state.releaseTag,
      checking: this.state.checking,
      updating: this.state.updating,
      progress: this.state.progress,
      restartRequired: this.state.restartRequired
    };
  }

  async _resolveGithubToken({ forceRefresh = false } = {}) {
    if (!forceRefresh && this._cachedToken) return this._cachedToken;
    const envToken = (this.config.githubToken || process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '').trim();
    if (envToken) {
      this._cachedToken = envToken;
      return envToken;
    }
    try {
      const { stdout } = await execFileAsync('gh', ['auth', 'token'], { timeout: 3000 });
      const tok = stdout.trim();
      if (tok) this._cachedToken = tok;
      return tok || null;
    } catch {
      return null;
    }
  }

  async checkForUpdates({ allowAutoInstall = false } = {}) {
    if (this._checkPromise) return this._checkPromise;
    this.state.checking = true;
    this.state.error = null;

    this._checkPromise = (async () => {
    try {
      const apiUrl = `https://api.github.com/repos/${this.repo}/releases/latest`;
      const baseHeaders = {
        Accept: 'application/vnd.github+json',
        'User-Agent': `doc-iptv-control-center/${this.state.currentVersion}`,
        'Cache-Control': 'no-cache'
      };

      let res = await this.fetchImpl(apiUrl, {
        headers: baseHeaders,
        cache: 'no-store',
        signal: AbortSignal.timeout(15000)
      });
      let usedAuth = false;

      // Private repos return 404/401 unauthenticated — transparently retry with GITHUB_TOKEN or local `gh auth token`
      if (res.status === 404 || res.status === 401 || res.status === 403) {
        res.body?.cancel?.().catch(() => {});
        const token = await this._resolveGithubToken();
        if (token) {
          usedAuth = true;
          res = await this.fetchImpl(apiUrl, {
            headers: { ...baseHeaders, Authorization: `Bearer ${token}` },
            cache: 'no-store',
            signal: AbortSignal.timeout(15000)
          });
        }
      }

      if (!res.ok) {
        throw new Error(`GitHub Releases API returned HTTP ${res.status}`);
      }

      const rel = await res.json();
      const tag = String(rel.tag_name || '').trim();
      const latest = normalizeVersion(tag);
      const isNewer = Boolean(latest) && compareSemver(latest, this.state.currentVersion) > 0;

      this.state.latestVersion = latest || this.state.currentVersion;
      this.state.releaseTag = tag || null;
      this.state.releaseName = rel.name || tag || null;
      this.state.releaseNotes = String(rel.body || '').slice(0, 6000);
      this.state.releaseUrl = rel.html_url || `https://github.com/${this.repo}/releases`;
      this.state.publishedAt = rel.published_at || null;
      this.state.assets = Array.isArray(rel.assets)
        ? rel.assets.map((a) => ({
            name: a.name,
            size: a.size,
            apiUrl: a.url || null,
            downloadUrl: a.browser_download_url,
            privateRepo: usedAuth
          }))
        : [];
      this.state.updateAvailable = isNewer;
      this.state.lastCheckedAt = new Date().toISOString();

      if (isNewer) {
        this._log(`New release detected: v${latest} (current: v${this.state.currentVersion})`, 'info');
      } else {
        this._log(`Checked GitHub Releases: up to date (v${this.state.currentVersion})`, 'ok');
      }

      if (isNewer && allowAutoInstall && this.config.autoUpdateInstall && !this.state.updating) {
        this._log(`Auto-install enabled — starting automatic update to v${latest}`, 'info');
        // Run async so checkForUpdates resolves immediately
        this.applyUpdate().catch((err) => {
          this.state.error = err.message;
          this._log(`Auto-install failed: ${err.message}`, 'bad');
        });
      }
    } catch (err) {
      this.state.error = err.message;
      this.state.lastCheckedAt = new Date().toISOString();
      this._log(`Update check failed: ${err.message}`, 'warn');
    } finally {
      this.state.checking = false;
      this._checkPromise = null;
    }

    return this.getStatus();
    })();
    return this._checkPromise;
  }

  async _downloadVerified(asset, expectedSha256) {
    const usePrivateApi = Boolean(asset.privateRepo && asset.apiUrl);
    let currentUrl = assertAllowedDownloadUrl(usePrivateApi ? asset.apiUrl : asset.downloadUrl);
    let headers = { 'User-Agent': `doc-iptv-control-center/${this.state.currentVersion}` };

    if (usePrivateApi) {
      const token = await this._resolveGithubToken();
      if (token) headers.Authorization = `Bearer ${token}`;
      headers.Accept = 'application/octet-stream';
    }

    let res = null;
    for (let hop = 0; hop < 6; hop += 1) {
      res = await this.fetchImpl(currentUrl, {
        redirect: 'manual',
        headers,
        signal: AbortSignal.timeout(60000)
      });
      if (res.status >= 300 && res.status < 400) {
        res.body?.cancel?.().catch(() => {});
        const loc = res.headers.get('location');
        if (!loc) throw new Error(`Redirect missing Location header for ${asset.name}`);
        const prevOrigin = new URL(currentUrl).origin;
        const resolved = new URL(loc, currentUrl).toString();
        currentUrl = assertAllowedDownloadUrl(resolved);
        // Strip Authorization & custom Accept when hopping across origins (e.g. api.github.com -> S3)
        if (new URL(currentUrl).origin !== prevOrigin) {
          headers = { 'User-Agent': `doc-iptv-control-center/${this.state.currentVersion}` };
        }
        continue;
      }
      break;
    }

    if (!res || !res.ok) throw new Error(`Download failed for ${asset.name}: HTTP ${res?.status || 'unknown'}`);

    const buf = Buffer.from(await res.arrayBuffer());
    if (expectedSha256) {
      const actual = sha256Buffer(buf);
      if (actual !== expectedSha256) {
        throw new Error(`SHA-256 mismatch for ${asset.name} (expected ${expectedSha256.slice(0, 12)}, got ${actual.slice(0, 12)})`);
      }
    }
    return buf;
  }

  async applyUpdate({ skipRestart = false, force = false } = {}) {
    if (this.state.updating) {
      throw new Error('An update is already in progress');
    }

    // Acquire lock synchronously BEFORE any await to prevent concurrent apply races
    this.state.updating = true;
    this.state.error = null;
    this.state.progress = 'Checking release metadata…';

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-iptv-update-'));

    try {
      if (!this.state.latestVersion || this.state.assets.length === 0) {
        await this.checkForUpdates({ allowAutoInstall: false });
      }
      if (this.state.error) {
        throw new Error(this.state.error);
      }
      if (!force && !this.state.updateAvailable) {
        this.state.progress = null;
        return { ok: true, alreadyUpToDate: true, version: this.state.currentVersion };
      }

      this.state.progress = 'Downloading SHA256SUMS.txt…';
      const targetVersion = this.state.latestVersion;
      const sumsAsset = this.state.assets.find((a) => a.name === 'SHA256SUMS.txt');
      if (!sumsAsset) {
        throw new Error('Release is missing SHA256SUMS.txt — refusing unverified update');
      }

      this._log(`Downloading checksum manifest for v${targetVersion}…`);
      const sumsBuf = await this._downloadVerified(sumsAsset, null);
      const shaMap = parseSha256Sums(sumsBuf.toString('utf8'));

      // 1. Update backend server + pre-built OLED UI
      const serverAsset = this.state.assets.find((a) => /^stremio-doc-iptv-addon-.*-server\.tar\.zst$/i.test(a.name));
      if (!serverAsset) {
        throw new Error('Release does not include a server.tar.zst bundle');
      }
      const serverSha = shaMap.get(serverAsset.name);
      if (!serverSha) throw new Error(`No SHA-256 entry found for ${serverAsset.name}`);

      this.state.progress = `Downloading & verifying ${serverAsset.name}…`;
      this._log(`Downloading ${serverAsset.name}…`);
      const serverBuf = await this._downloadVerified(serverAsset, serverSha);
      this._log(`SHA-256 verified for ${serverAsset.name} (${serverSha.slice(0, 12)}…)`, 'ok');

      const serverArchive = path.join(tmpDir, path.basename(serverAsset.name));
      const extractDir = path.join(tmpDir, 'server-extract');
      fs.mkdirSync(extractDir, { recursive: true });
      fs.writeFileSync(serverArchive, serverBuf);

      this.state.progress = 'Extracting server & OLED UI files…';
      await execFileAsync('tar', ['--zstd', '-xf', serverArchive, '-C', extractDir], { timeout: 60000 });

      // Check whether package.json dependencies changed
      const prevPkg = JSON.parse(fs.readFileSync(path.join(this.config.rootDir, 'package.json'), 'utf8'));
      const nextPkgPath = path.join(extractDir, 'package.json');
      const nextPkg = fs.existsSync(nextPkgPath) ? JSON.parse(fs.readFileSync(nextPkgPath, 'utf8')) : prevPkg;
      const depsChanged = JSON.stringify(prevPkg.dependencies || {}) !== JSON.stringify(nextPkg.dependencies || {});

      // Copy safe application directories & files (never touching data/ or user doc/*)
      const safeEntries = ['src', 'scripts', 'deploy', 'package.json', 'package-lock.json', 'README.md', 'kodi/plugin.video.doc.iptv.zip'];
      for (const relPath of safeEntries) {
        const srcPath = path.join(extractDir, relPath);
        if (!fs.existsSync(srcPath)) continue;
        const destPath = path.join(this.config.rootDir, relPath);
        fs.mkdirSync(path.dirname(destPath), { recursive: true });
        fs.cpSync(srcPath, destPath, { recursive: true, force: true });
      }
      // Replace ui/dist cleanly so old hashed Vite bundles do not accumulate
      const extractedDist = path.join(extractDir, 'ui', 'dist');
      if (fs.existsSync(extractedDist)) {
        const destDist = path.join(this.config.rootDir, 'ui', 'dist');
        const tmpDist = `${destDist}.new-${process.pid}`;
        const prevDist = `${destDist}.old-${process.pid}`;
        fs.mkdirSync(path.dirname(destDist), { recursive: true });
        fs.cpSync(extractedDist, tmpDist, { recursive: true, force: true });
        if (fs.existsSync(destDist)) fs.renameSync(destDist, prevDist);
        fs.renameSync(tmpDist, destDist);
        if (fs.existsSync(prevDist)) fs.rmSync(prevDist, { recursive: true, force: true });
      }
      this._log('Applied updated server engine, OLED UI, and Kodi add-on zip', 'ok');

      if (depsChanged) {
        this.state.progress = 'Installing updated Node dependencies…';
        this._log('package.json dependencies changed — running npm install --omit=dev…');
        await execFileAsync('npm', ['install', '--omit=dev'], { cwd: this.config.rootDir, timeout: 120000 });
      }

      // 2. Also update native Tauri 2 desktop binary if present locally
      const desktopAsset = this.state.assets.find((a) => /^doc-iptv-control-center-.*-linux-x86_64\.tar\.zst$/i.test(a.name));
      const desktopTargets = [
        path.join(this.config.rootDir, 'ui', 'src-tauri', 'target', 'release', 'doc-iptv-control-center'),
        path.join(os.homedir(), '.local', 'bin', 'doc-iptv-control-center')
      ].filter((p) => fs.existsSync(p));

      if (desktopAsset && desktopTargets.length > 0 && shaMap.has(desktopAsset.name)) {
        this.state.progress = `Updating native desktop binary (${desktopAsset.name})…`;
        this._log(`Downloading ${desktopAsset.name}…`);
        const desktopBuf = await this._downloadVerified(desktopAsset, shaMap.get(desktopAsset.name));
        const desktopArchive = path.join(tmpDir, path.basename(desktopAsset.name));
        const desktopExtract = path.join(tmpDir, 'desktop-extract');
        fs.mkdirSync(desktopExtract, { recursive: true });
        fs.writeFileSync(desktopArchive, desktopBuf);
        await execFileAsync('tar', ['--zstd', '-xf', desktopArchive, '-C', desktopExtract], { timeout: 60000 });

        const extractedSubdirs = fs.readdirSync(desktopExtract);
        const extractedBin = [
          path.join(desktopExtract, 'doc-iptv-control-center'),
          ...extractedSubdirs.map((d) => path.join(desktopExtract, d, 'doc-iptv-control-center'))
        ].find((p) => fs.existsSync(p) && fs.statSync(p).isFile());

        if (extractedBin) {
          for (const targetBin of desktopTargets) {
            const tmpDest = `${targetBin}.new-${process.pid}`;
            fs.copyFileSync(extractedBin, tmpDest);
            fs.chmodSync(tmpDest, 0o755);
            fs.renameSync(tmpDest, targetBin);
          }
          this._log(`Updated native desktop binary (${desktopTargets.length} location(s))`, 'ok');
          if (fs.existsSync('/usr/bin/doc-iptv-control-center')) {
            this._log(
              'Note: /usr/bin/doc-iptv-control-center is system-installed (root-owned); update it via pacman -U if you launch from /usr/bin.',
              'info'
            );
          }
        }
      }

      this.state.currentVersion = targetVersion;
      this.state.appliedVersion = targetVersion;
      this.state.updateAvailable = false;
      this.state.restartRequired = !skipRestart;
      this.state.progress = `Updated to v${targetVersion}!`;
      this._log(`Successfully updated to v${targetVersion}`, 'ok');

      if (!skipRestart) {
        this._log('Scheduling graceful systemd restart of stremio-doc-addon.service…', 'info');
        const restartTimer = setTimeout(() => {
          const child = spawn('systemctl', ['--user', 'restart', 'stremio-doc-addon.service'], {
            detached: true,
            stdio: 'ignore'
          });
          child.on('error', () => {});
          child.unref();
        }, 1200);
        restartTimer.unref?.();
      }

      return { ok: true, version: targetVersion, restarted: !skipRestart };
    } catch (err) {
      this.state.error = err.message;
      this.state.progress = null;
      this._log(`Update failed: ${err.message}`, 'bad');
      throw err;
    } finally {
      this.state.updating = false;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  startScheduler() {
    this.stopScheduler();
    if (!this.config.autoUpdateEnabled) return;

    // Initial check 30s after boot
    const initial = setTimeout(() => {
      if (this.config.autoUpdateEnabled) {
        this.checkForUpdates({ allowAutoInstall: true }).catch(() => {});
      }
      this._scheduleNext();
    }, 30000);
    initial.unref?.();
    this.timer = initial;
  }

  _scheduleNext() {
    const hours = Math.max(1, Math.min(168, Number(this.config.autoUpdateIntervalHours) || 6));
    this.timer = setTimeout(() => {
      if (this.config.autoUpdateEnabled) {
        this.checkForUpdates({ allowAutoInstall: true }).catch(() => {});
      }
      this._scheduleNext();
    }, hours * 3600 * 1000);
    this.timer.unref?.();
  }

  stopScheduler() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
