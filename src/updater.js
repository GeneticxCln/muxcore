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

function stripPkgRel(raw) {
  return normalizeVersion(String(raw || '').trim().replace(/-\d+$/, ''));
}

function shellQuote(p) {
  return `'${String(p).replace(/'/g, `'\\''`)}'`;
}

/**
 * Detects a system-installed MuxCore desktop package (new or legacy name)
 * via pacman, dpkg, or rpm and returns its version.
 */
export async function detectSystemDesktopPackage({
  execImpl = execFileAsync,
  existsImpl = fs.existsSync
} = {}) {
  const binaryPath = ['/usr/bin/muxcore-control-center', '/usr/bin/doc-iptv-control-center']
    .find((candidate) => existsImpl(candidate)) || null;
  if (!binaryPath) {
    return { installed: false, manager: null, version: null, rawVersion: null, binaryPath: null };
  }
  const pkgNames = binaryPath.includes('muxcore')
    ? ['muxcore-control-center', 'doc-iptv-control-center']
    : ['doc-iptv-control-center', 'muxcore-control-center'];

  for (const pkg of pkgNames) {
    try {
      const { stdout } = await execImpl('pacman', ['-Q', pkg], { timeout: 3000 });
      const parts = String(stdout || '').trim().split(/\s+/);
      if (parts.length >= 2 && parts[1]) {
        return {
          installed: true,
          manager: 'pacman',
          version: stripPkgRel(parts[1]),
          rawVersion: parts[1],
          binaryPath
        };
      }
    } catch {
      // not pacman-managed
    }
  }

  for (const pkg of pkgNames) {
    try {
      const { stdout } = await execImpl('dpkg-query', ['-W', '-f=${Version}', pkg], { timeout: 3000 });
      const raw = String(stdout || '').trim();
      if (raw) {
        return {
          installed: true,
          manager: 'apt',
          version: stripPkgRel(raw),
          rawVersion: raw,
          binaryPath
        };
      }
    } catch {
      // not dpkg-managed
    }
  }

  for (const pkg of pkgNames) {
    try {
      const { stdout } = await execImpl('rpm', ['-q', '--qf', '%{VERSION}', pkg], { timeout: 3000 });
      const raw = String(stdout || '').trim();
      if (raw && !/not installed/i.test(raw)) {
        return {
          installed: true,
          manager: 'dnf',
          version: stripPkgRel(raw),
          rawVersion: raw,
          binaryPath
        };
      }
    } catch {
      // not rpm-managed
    }
  }

  return { installed: true, manager: 'manual', version: null, rawVersion: null, binaryPath };
}

function matchDistroPackageAsset(assets, manager) {
  if (!Array.isArray(assets) || !manager) return null;
  const patterns = {
    pacman: [
      /^muxcore-control-center-.*-x86_64\.pkg\.tar\.zst$/i,
      /^doc-iptv-control-center-.*-x86_64\.pkg\.tar\.zst$/i
    ],
    apt: [
      /^muxcore-control-center_.*_amd64\.deb$/i,
      /^doc-iptv-control-center_.*_amd64\.deb$/i
    ],
    dnf: [
      /^muxcore-control-center-.*\.x86_64\.rpm$/i,
      /^doc-iptv-control-center-.*\.x86_64\.rpm$/i
    ]
  };
  for (const pattern of patterns[manager] || []) {
    const match = assets.find((a) => pattern.test(a.name));
    if (match) return match;
  }
  return null;
}

function buildManualInstallCommand(manager, pkgPath) {
  const q = shellQuote(pkgPath);
  if (manager === 'pacman') return `sudo pacman -U ${q}`;
  if (manager === 'apt') return `sudo apt install ${q}`;
  if (manager === 'dnf') return `sudo dnf install ${q}`;
  return null;
}

function buildPkexecArgs(manager, pkgPath) {
  if (manager === 'pacman') return ['pacman', '-U', '--noconfirm', pkgPath];
  if (manager === 'apt') return ['apt-get', 'install', '-y', pkgPath];
  if (manager === 'dnf') return ['dnf', 'install', '-y', pkgPath];
  return null;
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
  constructor({
    config,
    logActivity = null,
    fetchImpl = globalThis.fetch,
    execImpl = execFileAsync,
    detectDesktopPkg = detectSystemDesktopPackage
  }) {
    this.config = config;
    this.logActivity = logActivity;
    this.fetchImpl = fetchImpl;
    this.execImpl = execImpl;
    this.detectDesktopPkg = detectDesktopPkg;
    this.timer = null;
    this._checkPromise = null;

    const serverVer = normalizeVersion(config.addonVersion || '3.0.0');
    this.state = {
      currentVersion: serverVer,
      serverVersion: serverVer,
      desktopVersion: null,
      runningDesktopVersion: null,
      systemPackageVersion: null,
      desktopPackageManager: null,
      latestVersion: null,
      serverUpdateAvailable: false,
      desktopUpdateAvailable: false,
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
      desktopRestartRequired: false,
      manualInstallCommand: null,
      error: null,
      logs: []
    };
  }

  _recomputeAvailability() {
    const latest = this.state.latestVersion;
    const serverVer = this.state.serverVersion || this.state.currentVersion;
    const sysVer = this.state.systemPackageVersion;
    const runVer = this.state.runningDesktopVersion;
    // Surface the oldest installed desktop version if running & system package diverge
    let effectiveDesktop = runVer || sysVer || null;
    if (runVer && sysVer) {
      effectiveDesktop = compareSemver(runVer, sysVer) <= 0 ? runVer : sysVer;
    }
    this.state.desktopVersion = effectiveDesktop;
    this.state.serverUpdateAvailable = Boolean(latest) && compareSemver(latest, serverVer) > 0;
    this.state.desktopUpdateAvailable = Boolean(
      latest &&
        ((runVer && compareSemver(latest, runVer) > 0) ||
          (sysVer && compareSemver(latest, sysVer) > 0))
    );
    this.state.updateAvailable = this.state.serverUpdateAvailable || this.state.desktopUpdateAvailable;
  }

  reportRunningDesktopVersion(rawVersion) {
    if (typeof rawVersion !== 'string') return;
    const cleaned = normalizeVersion(rawVersion);
    if (!/^\d+\.\d+\.\d+/.test(cleaned)) return;
    if (this.state.runningDesktopVersion !== cleaned) {
      this.state.runningDesktopVersion = cleaned;
      this._recomputeAvailability();
    }
  }

  async refreshDesktopPackageInfo() {
    try {
      const info = await this.detectDesktopPkg({ execImpl: this.execImpl });
      this.state.systemPackageVersion = info?.version || null;
      this.state.desktopPackageManager = info?.manager || null;
      this._recomputeAvailability();
      return info || { installed: false, manager: null, version: null, rawVersion: null, binaryPath: null };
    } catch {
      return { installed: false, manager: null, version: null, rawVersion: null, binaryPath: null };
    }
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
      serverVersion: this.state.serverVersion,
      desktopVersion: this.state.desktopVersion,
      latestVersion: this.state.latestVersion,
      serverUpdateAvailable: this.state.serverUpdateAvailable,
      desktopUpdateAvailable: this.state.desktopUpdateAvailable,
      updateAvailable: this.state.updateAvailable,
      releaseTag: this.state.releaseTag,
      checking: this.state.checking,
      updating: this.state.updating,
      progress: this.state.progress,
      restartRequired: this.state.restartRequired,
      desktopRestartRequired: this.state.desktopRestartRequired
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

  async checkForUpdates({ allowAutoInstall = false, desktopVersion = null } = {}) {
    if (desktopVersion) this.reportRunningDesktopVersion(desktopVersion);
    if (this._checkPromise) return this._checkPromise;
    this.state.checking = true;
    this.state.error = null;

    this._checkPromise = (async () => {
    try {
      await this.refreshDesktopPackageInfo();
      const apiUrl = `https://api.github.com/repos/${this.repo}/releases/latest`;
      const baseHeaders = {
        Accept: 'application/vnd.github+json',
        'User-Agent': `muxcore-control-center/${this.state.currentVersion}`,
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
      this._recomputeAvailability();
      if (!this.state.desktopUpdateAvailable) {
        this.state.manualInstallCommand = null;
      }
      this.state.lastCheckedAt = new Date().toISOString();

      const isNewer = this.state.updateAvailable;
      if (this.state.serverUpdateAvailable && this.state.desktopUpdateAvailable) {
        this._log(
          `New release detected: v${latest} (server: v${this.state.serverVersion}, desktop: v${this.state.desktopVersion})`,
          'info'
        );
      } else if (this.state.desktopUpdateAvailable) {
        this._log(
          `Desktop app update available: v${latest} (desktop: v${this.state.desktopVersion}, server already v${this.state.serverVersion})`,
          'info'
        );
      } else if (this.state.serverUpdateAvailable) {
        this._log(`New release detected: v${latest} (current: v${this.state.serverVersion})`, 'info');
      } else {
        const extra = this.state.desktopVersion ? `, desktop: v${this.state.desktopVersion}` : '';
        this._log(`Checked GitHub Releases: up to date (server: v${this.state.serverVersion}${extra}, latest: v${this.state.latestVersion})`, 'ok');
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
    let headers = { 'User-Agent': `muxcore-control-center/${this.state.currentVersion}` };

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
          headers = { 'User-Agent': `muxcore-control-center/${this.state.currentVersion}` };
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

    let tmpDir = null;

    try {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'muxcore-update-'));
      if (!this.state.latestVersion || this.state.assets.length === 0) {
        await this.checkForUpdates({ allowAutoInstall: false });
      }
      if (this.state.error) {
        throw new Error(this.state.error);
      }
      const systemPkg = await this.refreshDesktopPackageInfo();
      if (!force && !this.state.updateAvailable) {
        this.state.progress = null;
        return { ok: true, alreadyUpToDate: true, version: this.state.currentVersion };
      }

      this.state.progress = 'Downloading SHA256SUMS.txt…';
      this.state.manualInstallCommand = null;
      const targetVersion = this.state.latestVersion;
      const sumsAsset = this.state.assets.find((a) => a.name === 'SHA256SUMS.txt');
      if (!sumsAsset) {
        throw new Error('Release is missing SHA256SUMS.txt — refusing unverified update');
      }

      this._log(`Downloading checksum manifest for v${targetVersion}…`);
      const sumsBuf = await this._downloadVerified(sumsAsset, null);
      const shaMap = parseSha256Sums(sumsBuf.toString('utf8'));

      // 1. Update backend server + pre-built OLED UI when server is behind (or forced)
      let updatedServer = false;
      if (force || this.state.serverUpdateAvailable) {
        const serverAsset = this.state.assets.find((a) =>
          /^(?:muxcore|stremio-doc-iptv-addon)-.*-server\.tar\.zst$/i.test(a.name)
        );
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
        await this.execImpl('tar', ['--zstd', '-xf', serverArchive, '-C', extractDir], { timeout: 60000 });

        // Check whether package.json dependencies changed
        const prevPkg = JSON.parse(fs.readFileSync(path.join(this.config.rootDir, 'package.json'), 'utf8'));
        const nextPkgPath = path.join(extractDir, 'package.json');
        const nextPkg = fs.existsSync(nextPkgPath) ? JSON.parse(fs.readFileSync(nextPkgPath, 'utf8')) : prevPkg;
        const depsChanged = JSON.stringify(prevPkg.dependencies || {}) !== JSON.stringify(nextPkg.dependencies || {});

        // Copy safe application directories & files (never touching data/ or user doc/*)
        const safeEntries = [
          'src',
          'scripts',
          'deploy',
          'package.json',
          'package-lock.json',
          'README.md',
          'kodi/muxcore-kodi-plugin.zip',
          'kodi/plugin.video.doc.iptv.zip'
        ];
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
          await this.execImpl('npm', ['install', '--omit=dev'], { cwd: this.config.rootDir, timeout: 120000 });
        }
        updatedServer = true;
        this.state.currentVersion = targetVersion;
        this.state.serverVersion = targetVersion;
      }

      // 2. Update user-writable native Tauri 2 desktop binaries if present locally
      const desktopAsset = this.state.assets.find((a) =>
        /^(?:muxcore-control-center|doc-iptv-control-center)-.*-linux-x86_64\.tar\.zst$/i.test(a.name)
      );
      const desktopTargets = [
        path.join(this.config.rootDir, 'ui', 'src-tauri', 'target', 'release', 'muxcore-control-center'),
        path.join(this.config.rootDir, 'ui', 'src-tauri', 'target', 'release', 'doc-iptv-control-center'),
        path.join(os.homedir(), '.local', 'bin', 'muxcore-control-center'),
        path.join(os.homedir(), '.local', 'bin', 'doc-iptv-control-center')
      ].filter((p) => fs.existsSync(p));

      let updatedDesktop = false;
      if (desktopAsset && desktopTargets.length > 0 && shaMap.has(desktopAsset.name)) {
        this.state.progress = `Updating native desktop binary (${desktopAsset.name})…`;
        this._log(`Downloading ${desktopAsset.name}…`);
        const desktopBuf = await this._downloadVerified(desktopAsset, shaMap.get(desktopAsset.name));
        const desktopArchive = path.join(tmpDir, path.basename(desktopAsset.name));
        const desktopExtract = path.join(tmpDir, 'desktop-extract');
        fs.mkdirSync(desktopExtract, { recursive: true });
        fs.writeFileSync(desktopArchive, desktopBuf);
        await this.execImpl('tar', ['--zstd', '-xf', desktopArchive, '-C', desktopExtract], { timeout: 60000 });

        const extractedSubdirs = fs.readdirSync(desktopExtract);
        const extractedBin = [
          path.join(desktopExtract, 'muxcore-control-center'),
          path.join(desktopExtract, 'doc-iptv-control-center'),
          ...extractedSubdirs.flatMap((d) => [
            path.join(desktopExtract, d, 'muxcore-control-center'),
            path.join(desktopExtract, d, 'doc-iptv-control-center')
          ])
        ].find((p) => fs.existsSync(p) && fs.statSync(p).isFile());

        if (extractedBin) {
          for (const targetBin of desktopTargets) {
            const tmpDest = `${targetBin}.new-${process.pid}`;
            fs.copyFileSync(extractedBin, tmpDest);
            fs.chmodSync(tmpDest, 0o755);
            fs.renameSync(tmpDest, targetBin);
          }
          updatedDesktop = true;
          this._log(`Updated native desktop binary (${desktopTargets.length} location(s))`, 'ok');
        }
      }

      // 3. Update system-installed /usr/bin/doc-iptv-control-center via verified distro package + pkexec
      let systemPkgPendingManual = false;
      const distroAsset = systemPkg.installed ? matchDistroPackageAsset(this.state.assets, systemPkg.manager) : null;
      const needsSystemPkgUpgrade = Boolean(
        systemPkg.installed &&
          distroAsset &&
          shaMap.has(distroAsset.name) &&
          (force || !systemPkg.version || compareSemver(targetVersion, systemPkg.version) > 0)
      );

      if (needsSystemPkgUpgrade) {
        this.state.progress = `Downloading & verifying ${distroAsset.name}…`;
        this._log(`Downloading system desktop package ${distroAsset.name}…`);
        const pkgBuf = await this._downloadVerified(distroAsset, shaMap.get(distroAsset.name));
        this._log(`SHA-256 verified for ${distroAsset.name}`, 'ok');

        const updatesDir = path.join(this.config.dataDir || path.join(this.config.rootDir, 'data'), 'updates');
        fs.mkdirSync(updatesDir, { recursive: true });
        const pkgPath = path.join(updatesDir, path.basename(distroAsset.name));
        fs.writeFileSync(pkgPath, pkgBuf, { mode: 0o644 });
        try {
          fs.chmodSync(pkgPath, 0o644);
        } catch {
          // ignore non-POSIX
        }

        const pkexecArgs = buildPkexecArgs(systemPkg.manager, pkgPath);
        const manualCmd = buildManualInstallCommand(systemPkg.manager, pkgPath);
        if (pkexecArgs) {
          this.state.progress = `Installing ${distroAsset.name} (authenticate if prompted)…`;
          this._log(`Running pkexec ${pkexecArgs.join(' ')}…`, 'info');
          try {
            await this.execImpl('pkexec', pkexecArgs, { timeout: 120000 });
            const refreshed = await this.refreshDesktopPackageInfo();
            updatedDesktop = true;
            this.state.desktopRestartRequired = true;
            this.state.manualInstallCommand = null;
            this._log(
              `Upgraded system desktop package to v${refreshed.version || targetVersion} via ${systemPkg.manager}`,
              'ok'
            );
          } catch (err) {
            systemPkgPendingManual = true;
            this.state.manualInstallCommand = manualCmd;
            this._log(
              `System desktop package verified at ${pkgPath}, but pkexec did not complete (${err.message}). Run: ${manualCmd}`,
              'warn'
            );
          }
        }
      } else if (systemPkg.installed && systemPkg.manager === 'manual' && (force || this.state.desktopUpdateAvailable)) {
        this._log(
          `Note: ${systemPkg.binaryPath || '/usr/bin/muxcore-control-center'} is manually installed (root-owned) and could not be auto-upgraded.`,
          'warn'
        );
      }

      if (updatedDesktop && !systemPkgPendingManual && !systemPkg.installed) {
        this.state.desktopRestartRequired = true;
      }

      this._recomputeAvailability();
      if (!systemPkgPendingManual && updatedDesktop && !this.state.systemPackageVersion) {
        this.state.runningDesktopVersion = targetVersion;
        this._recomputeAvailability();
      }

      this.state.appliedVersion = targetVersion;
      this.state.restartRequired = updatedServer && !skipRestart;
      this.state.progress = systemPkgPendingManual
        ? `Server updated; run manual desktop package command to finish v${targetVersion}`
        : `Updated to v${targetVersion}!`;
      this._log(
        systemPkgPendingManual
          ? `Server on v${this.state.serverVersion}; desktop package awaits manual install command`
          : `Successfully updated to v${targetVersion}`,
        systemPkgPendingManual ? 'warn' : 'ok'
      );

      if (updatedServer && !skipRestart) {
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

      return {
        ok: true,
        version: targetVersion,
        updatedServer,
        updatedDesktop,
        manualInstallCommand: this.state.manualInstallCommand,
        restarted: updatedServer && !skipRestart
      };
    } catch (err) {
      this.state.error = err.message;
      this.state.progress = null;
      this._log(`Update failed: ${err.message}`, 'bad');
      throw err;
    } finally {
      this.state.updating = false;
      if (tmpDir) {
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* cleanup must not mask result */ }
      }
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
