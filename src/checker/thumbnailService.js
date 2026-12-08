import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { parseAndValidateUrl, resolveAndValidateHost } from '../security/ssrf.js';

const CACHE_TTL_MS = 10 * 60 * 1000;
const CAPTURE_TIMEOUT_MS = 10_000;
const MAX_CONCURRENT = 2;

let activeCaptures = 0;
const inFlightByKey = new Map();

function formatHeadersArg(headersObj, defaultUserAgent) {
  const merged = {
    'User-Agent': defaultUserAgent || 'VLC/3.0.20 LibVLC/3.0.20',
    ...(headersObj || {})
  };
  return Object.entries(merged)
    .filter(([k, v]) => k && v != null && !/[\r\n]/.test(String(k)) && !/[\r\n]/.test(String(v)))
    .map(([k, v]) => `${k}: ${v}`)
    .join('\r\n');
}

/**
 * Captures a single JPEG preview frame from a verified stream via ffmpeg, cached in `data/thumbs/`.
 * Returns `{ filePath, cached }` or throws on SSRF block / ffmpeg failure / timeout.
 */
export async function captureSourceThumbnail(source, config, { force = false } = {}) {
  if (!source || !source.url) {
    throw new Error('Source URL is missing');
  }

  const parsedUrl = parseAndValidateUrl(source.url);
  await resolveAndValidateHost(parsedUrl.hostname, {
    allowPrivateHosts: config.allowPrivateHosts,
    trustedPrivateCidrs: config.trustedPrivateCidrs
  });

  const thumbDir = path.join(config.dataDir, 'thumbs');
  fs.mkdirSync(thumbDir, { recursive: true });
  const filePath = path.join(thumbDir, `src-${Number(source.id)}.jpg`);

  if (!force && fs.existsSync(filePath)) {
    const stat = fs.statSync(filePath);
    if (stat.size > 512 && Date.now() - stat.mtimeMs < CACHE_TTL_MS) {
      return { filePath, cached: true };
    }
  }

  const dedupeKey = String(source.id);
  if (inFlightByKey.has(dedupeKey)) {
    return inFlightByKey.get(dedupeKey);
  }

  if (activeCaptures >= MAX_CONCURRENT) {
    throw new Error('Thumbnail capture queue busy — retry in a moment');
  }

  const promise = new Promise((resolve, reject) => {
    activeCaptures += 1;
    const tmpPath = `${filePath}.${Date.now()}.tmp.jpg`;
    let headers = null;
    if (source.headers_json) {
      try {
        headers = JSON.parse(source.headers_json);
      } catch {
        headers = null;
      }
    }

    const headerStr = formatHeadersArg(headers, config.defaultUserAgent);
    const args = [
      '-nostdin',
      '-hide_banner',
      '-loglevel',
      'error',
      '-rw_timeout',
      '6000000',
      ...(headerStr ? ['-headers', `${headerStr}\r\n`] : []),
      '-i',
      source.url,
      '-frames:v',
      '1',
      '-vf',
      'scale=640:-2',
      '-q:v',
      '5',
      '-y',
      tmpPath
    ];

    const child = spawn(config.ffmpegPath || 'ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      if (stderr.length < 1024) stderr += chunk.toString('utf8');
    });

    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
    }, CAPTURE_TIMEOUT_MS);

    child.on('error', (err) => {
      clearTimeout(timer);
      activeCaptures = Math.max(0, activeCaptures - 1);
      try {
        fs.unlinkSync(tmpPath);
      } catch {}
      reject(new Error(`ffmpeg unavailable: ${err.message}`));
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      activeCaptures = Math.max(0, activeCaptures - 1);
      if (code === 0 && fs.existsSync(tmpPath) && fs.statSync(tmpPath).size > 256) {
        try {
          fs.renameSync(tmpPath, filePath);
          resolve({ filePath, cached: false });
          return;
        } catch (err) {
          reject(err);
          return;
        }
      }
      try {
        fs.unlinkSync(tmpPath);
      } catch {}
      reject(new Error(stderr.trim().split('\n')[0] || `Thumbnail capture failed (exit ${code})`));
    });
  }).finally(() => {
    inFlightByKey.delete(dedupeKey);
  });

  inFlightByKey.set(dedupeKey, promise);
  return promise;
}
