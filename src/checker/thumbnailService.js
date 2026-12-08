import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { HostLimiter } from './hostLimiter.js';
import { probeHttpStages, readBoundedBody } from './httpStages.js';
import { safeHttpRequest } from '../security/ssrf.js';

const CACHE_TTL_MS = 10 * 60 * 1000;
const CAPTURE_TIMEOUT_MS = 10_000;
const MAX_SAMPLE_BYTES = 3 * 1024 * 1024; // 3 MB bounded local sample
const MAX_CONCURRENT = 2;

let activeCaptures = 0;
const inFlightByKey = new Map();

/**
 * Fetches a bounded media sample strictly through the DNS-pinned, SSRF-protected
 * HTTP client (`safeHttpRequest`), then runs ffmpeg offline with `-protocol_whitelist file,pipe`
 * so ffmpeg can NEVER make unvalidated network requests, follow redirects to private IPs,
 * or read arbitrary local paths from HLS playlists.
 */
async function downloadSafeSampleToFile(source, config, tmpSamplePath) {
  let headers = null;
  if (source.headers_json) {
    try {
      headers = JSON.parse(source.headers_json);
    } catch {
      headers = null;
    }
  }
  const ssrfOpts = {
    allowPrivateHosts: config.allowPrivateHosts,
    trustedPrivateCidrs: config.trustedPrivateCidrs,
    maxRedirects: config.maxRedirects
  };
  const limiter = new HostLimiter(config);
  const probe = await probeHttpStages(
    { id: source.id, url: source.url, headers },
    { ...config, httpTimeoutMs: Math.min(config.httpTimeoutMs || 6000, 6000) },
    limiter,
    ssrfOpts
  );

  const reqHeaders = {
    'User-Agent': config.defaultUserAgent || 'VLC/3.0.20 LibVLC/3.0.20',
    Accept: '*/*',
    ...(headers || {})
  };

  const targets = [];
  if (probe.sampleTarget?.kind === 'hls') {
    if (probe.sampleTarget.initUrl) targets.push(probe.sampleTarget.initUrl);
    if (probe.sampleTarget.segmentUrls?.[0]) targets.push(probe.sampleTarget.segmentUrls[0]);
  } else if (probe.sampleTarget?.kind === 'direct') {
    targets.push(probe.sampleTarget.url);
  } else {
    targets.push(source.url);
  }

  const buffers = [];
  let totalBytes = 0;
  for (const targetUrl of targets) {
    const remaining = MAX_SAMPLE_BYTES - totalBytes;
    if (remaining <= 0) break;
    const res = await safeHttpRequest(
      targetUrl,
      { headers: reqHeaders, timeoutMs: 5500 },
      ssrfOpts
    );
    if (res.statusCode < 200 || res.statusCode >= 300) {
      res.body.on('error', () => {});
      res.body.destroy();
      throw new Error(`Stream returned HTTP ${res.statusCode}`);
    }
    const body = await readBoundedBody(res.body, { maxBytes: remaining, timeoutMs: 5500 });
    if (body.buffer.length > 0) {
      buffers.push(body.buffer);
      totalBytes += body.buffer.length;
    }
  }

  if (totalBytes < 1024) {
    throw new Error('Stream returned insufficient media data for snapshot');
  }
  const sample = Buffer.concat(buffers, totalBytes);
  // The sample must be media, not a playlist. FFmpeg reads this local file with the `file` protocol
  // whitelisted (needed for the temp file itself), so a hostile host serving an attacker-authored
  // HLS/concat manifest could otherwise make the demuxer open arbitrary local paths.
  const head = sample.subarray(0, 64).toString('latin1').replace(/^\uFEFF/, '').trimStart();
  if (head.startsWith('#EXTM3U')) {
    throw new Error('Stream returned a playlist instead of media');
  }
  fs.writeFileSync(tmpSamplePath, sample);
}

/**
 * Captures a single JPEG preview frame from a verified stream via SSRF-safe sample download
 * + local-only ffmpeg decoding, cached in `data/thumbs/`.
 */
export async function captureSourceThumbnail(source, config, { force = false } = {}) {
  if (!source || !source.url) {
    throw new Error('Source URL is missing');
  }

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

  const promise = (async () => {
    activeCaptures += 1;
    const tmpSamplePath = path.join(os.tmpdir(), `doc-iptv-thumb-${source.id}-${Date.now()}.bin`);
    const tmpOutPath = `${filePath}.${Date.now()}.tmp.jpg`;
    try {
      await downloadSafeSampleToFile(source, config, tmpSamplePath);

      await new Promise((resolve, reject) => {
        let settled = false;
        const finish = (err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (err) reject(err);
          else resolve();
        };

        const args = [
          '-nostdin',
          '-hide_banner',
          '-loglevel',
          'error',
          '-protocol_whitelist',
          'file,pipe',
          '-i',
          tmpSamplePath,
          '-frames:v',
          '1',
          '-vf',
          'scale=640:-2',
          '-q:v',
          '5',
          '-y',
          tmpOutPath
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
          finish(new Error('Thumbnail decode timed out'));
        }, CAPTURE_TIMEOUT_MS);

        child.on('error', (err) => {
          finish(new Error(`ffmpeg unavailable: ${err.message}`));
        });

        child.on('close', (code) => {
          if (code === 0 && fs.existsSync(tmpOutPath) && fs.statSync(tmpOutPath).size > 256) {
            try {
              fs.renameSync(tmpOutPath, filePath);
              finish(null);
            } catch (err) {
              finish(err);
            }
            return;
          }
          finish(new Error(stderr.trim().split('\n')[0] || `Thumbnail capture failed (exit ${code})`));
        });
      });

      return { filePath, cached: false };
    } finally {
      activeCaptures = Math.max(0, activeCaptures - 1);
      try {
        fs.unlinkSync(tmpSamplePath);
      } catch {}
      try {
        if (fs.existsSync(tmpOutPath)) fs.unlinkSync(tmpOutPath);
      } catch {}
    }
  })().finally(() => {
    inFlightByKey.delete(dedupeKey);
  });

  inFlightByKey.set(dedupeKey, promise);
  return promise;
}
