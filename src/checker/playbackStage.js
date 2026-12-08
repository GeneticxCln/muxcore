import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { safeHttpRequest, stripSensitiveHeaders } from '../security/ssrf.js';
import { classifyM3uDocument } from '../parsers/m3uParser.js';
import { readBoundedBody } from './httpStages.js';

const activeChildren = new Set();

/**
 * Terminates all in-flight ffprobe/ffmpeg child processes cleanly (e.g. on process shutdown).
 */
export function killAllPlaybackChildren() {
  for (const child of activeChildren) {
    try {
      child.kill('SIGKILL');
    } catch {
      // Ignore already exited child
    }
  }
  activeChildren.clear();
}

function runBoundedProcess(command, args, timeoutMs) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let finished = false;
    let timedOut = false;
    let killEscalationTimer = null;

    const child = spawn(command, args, {
      stdio: ['ignore', 'pipe', 'pipe']
    });
    activeChildren.add(child);

    const finalize = (result) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeoutTimer);
      if (killEscalationTimer) clearTimeout(killEscalationTimer);
      activeChildren.delete(child);
      resolve(result);
    };

    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGTERM');
      } catch {
        // Ignore
      }
      killEscalationTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // Ignore
        }
      }, 1000);
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      if (stdout.length < 4 * 1024 * 1024) stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      if (stderr.length < 64 * 1024) stderr += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      finalize({
        ok: false,
        exitCode: null,
        signal: null,
        timedOut,
        stdout,
        stderr: err.message
      });
    });

    child.on('close', (code, signal) => {
      finalize({
        ok: !timedOut && code === 0 && !signal,
        exitCode: code,
        signal,
        timedOut,
        stdout,
        stderr: stderr.trim()
      });
    });
  });
}

function formatResolution(height) {
  if (!Number.isFinite(height) || height <= 0) return null;
  if (height >= 2100) return '2160p';
  if (height >= 1400) return '1440p';
  if (height >= 1000) return '1080p';
  if (height >= 700) return '720p';
  if (height >= 540) return '576p';
  if (height >= 450) return '480p';
  return `${height}p`;
}

function headersForSampleUrl(sampleTarget, targetUrl) {
  const baseHeaders = sampleTarget.headers || {};
  if (!sampleTarget.sourceOrigin) return baseHeaders;
  try {
    if (new URL(targetUrl).origin === sampleTarget.sourceOrigin) {
      return baseHeaders;
    }
  } catch {
    // Strip conservatively if URL cannot be parsed
  }
  return stripSensitiveHeaders(baseHeaders);
}

async function refreshLiveHlsTargets(sampleTarget, config, ssrfOpts, timeoutMs) {
  const refreshUrl = sampleTarget.playlistUrl || sampleTarget.sourceUrl;
  if (!refreshUrl) return null;

  const headers = headersForSampleUrl(sampleTarget, refreshUrl);
  const res = await safeHttpRequest(refreshUrl, { headers, timeoutMs }, ssrfOpts);
  if (res.statusCode < 200 || res.statusCode >= 300) {
    res.body.on('error', () => {});
    res.body.destroy();
    return null;
  }
  const read = await readBoundedBody(res.body, {
    maxBytes: config.remoteM3uMaxBytes,
    timeoutMs
  });
  const classified = classifyM3uDocument(read.buffer.toString('utf8'));
  if (classified.format !== 'hls_media' || classified.segments.length === 0) return null;

  let initUrl = null;
  if (classified.initMapUri) {
    try {
      initUrl = new URL(classified.initMapUri, res.finalUrl).toString();
    } catch {
      initUrl = null;
    }
  }
  const segmentUrls = [];
  for (const seg of classified.segments.slice(0, 2)) {
    try {
      segmentUrls.push(new URL(seg, res.finalUrl).toString());
    } catch {
      // Ignore malformed segment entry
    }
  }
  return segmentUrls.length > 0 ? { initUrl, segmentUrls } : null;
}

/**
 * Fetches a bounded media sample through our SSRF-validated, DNS-pinned HTTP client.
 * Neither ffprobe nor ffmpeg ever opens a network socket or performs DNS resolution.
 */
async function downloadBoundedSample(sampleTarget, config, ssrfOptions) {
  const ssrfOpts = {
    allowPrivateHosts: config.allowPrivateHosts,
    trustedPrivateCidrs: config.trustedPrivateCidrs,
    maxRedirects: config.maxRedirects,
    ...ssrfOptions
  };

  const maxBytes = config.playbackSampleMaxBytes;
  const timeoutMs = config.playbackSampleFetchMs;

  if (sampleTarget.kind === 'direct') {
    const headers = headersForSampleUrl(sampleTarget, sampleTarget.url);
    const res = await safeHttpRequest(sampleTarget.url, { headers, timeoutMs }, ssrfOpts);
    if (res.statusCode < 200 || res.statusCode >= 300) {
      res.body.on('error', () => {});
      res.body.destroy();
      throw new Error(`Sample fetch HTTP ${res.statusCode}`);
    }
    const { buffer } = await readBoundedBody(res.body, { maxBytes, timeoutMs });
    if (buffer.length === 0) throw new Error('Empty sample payload');
    return buffer;
  }

  // HLS: fetch optional init map + first 1-2 segments within a shared overall budget.
  // If the first segment rotated off a live sliding window (403/404/406/410) between
  // Tier 1 and Tier 2, re-fetch the live media playlist once to grab current segments.
  const fetchHlsBatch = async (initUrl, segUrls, deadline) => {
    const remainingTime = () => Math.max(250, deadline - Date.now());
    const chunks = [];
    let totalBytes = 0;
    let mediaBytes = 0;

    if (initUrl) {
      const initHeaders = headersForSampleUrl(sampleTarget, initUrl);
      const res = await safeHttpRequest(initUrl, { headers: initHeaders, timeoutMs: remainingTime() }, ssrfOpts);
      if (res.statusCode < 200 || res.statusCode >= 300) {
        res.body.on('error', () => {});
        res.body.destroy();
        const err = new Error(`HLS init map HTTP ${res.statusCode}`);
        err.statusCode = res.statusCode;
        throw err;
      }
      const { buffer } = await readBoundedBody(res.body, { maxBytes, timeoutMs: remainingTime() });
      if (buffer.length > 0) {
        chunks.push(buffer);
        totalBytes += buffer.length;
      }
    }

    for (const url of (segUrls || []).slice(0, 2)) {
      const remaining = maxBytes - totalBytes;
      if (remaining <= 0) break;
      if (mediaBytes > 0 && Date.now() >= deadline) break;

      const segHeaders = headersForSampleUrl(sampleTarget, url);
      const res = await safeHttpRequest(url, { headers: segHeaders, timeoutMs: remainingTime() }, ssrfOpts);
      if (res.statusCode < 200 || res.statusCode >= 300) {
        res.body.on('error', () => {});
        res.body.destroy();
        if (mediaBytes === 0) {
          const err = new Error(`HLS sample segment HTTP ${res.statusCode}`);
          err.statusCode = res.statusCode;
          throw err;
        }
        break;
      }

      const { buffer } = await readBoundedBody(res.body, { maxBytes: remaining, timeoutMs: remainingTime() });
      if (buffer.length > 0) {
        chunks.push(buffer);
        totalBytes += buffer.length;
        mediaBytes += buffer.length;
      }
    }

    if (mediaBytes === 0) throw new Error('HLS sample contained zero media bytes');
    return Buffer.concat(chunks, totalBytes);
  };

  const deadline = Date.now() + timeoutMs;
  try {
    return await fetchHlsBatch(sampleTarget.initUrl, sampleTarget.segmentUrls, deadline);
  } catch (err) {
    if ([403, 404, 406, 410].includes(err.statusCode) && (sampleTarget.playlistUrl || sampleTarget.sourceUrl)) {
      const refreshed = await refreshLiveHlsTargets(sampleTarget, config, ssrfOpts, timeoutMs);
      if (refreshed) {
        return await fetchHlsBatch(refreshed.initUrl, refreshed.segmentUrls, Date.now() + timeoutMs);
      }
    }
    throw err;
  }
}

/**
 * Stage 4: Point-in-time playable verification.
 * Strictly defines `playable` as ALL four conditions succeeding:
 *   1. ffprobe exits with code 0.
 *   2. At least one valid video or audio media stream is detected.
 *   3. ffmpeg successfully decodes the bounded local sample to null with exit code 0.
 *   4. No timeout or abnormal process termination occurs.
 *
 * Enforces `-protocol_whitelist file,pipe` on both ffprobe and ffmpeg so subprocesses
 * can NEVER perform outbound network connections or unvalidated DNS lookups.
 */
export async function verifyStage4Playable(sampleTarget, config, ssrfOptions = {}) {
  let tmpDir = null;
  try {
    const sampleBuffer = await downloadBoundedSample(sampleTarget, config, ssrfOptions);
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stremio-stage4-'));
    const samplePath = path.join(tmpDir, 'sample.bin');
    await fs.writeFile(samplePath, sampleBuffer);

    // 1 & 2. Run ffprobe strictly on local file
    const probeRes = await runBoundedProcess(
      config.ffprobePath,
      [
        '-v', 'error',
        '-protocol_whitelist', 'file,pipe',
        '-show_streams',
        '-show_format',
        '-of', 'json',
        samplePath
      ],
      config.playbackTimeoutMs
    );

    if (!probeRes.ok) {
      return {
        playable: false,
        error: probeRes.timedOut
          ? 'ffprobe timed out'
          : `ffprobe failed (code=${probeRes.exitCode}, signal=${probeRes.signal}): ${probeRes.stderr || 'unknown error'}`
      };
    }

    let parsed;
    try {
      parsed = JSON.parse(probeRes.stdout || '{}');
    } catch {
      return { playable: false, error: 'ffprobe returned invalid JSON' };
    }

    const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
    const videoStream = streams.find((s) => s.codec_type === 'video' && s.codec_name);
    const audioStream = streams.find((s) => s.codec_type === 'audio' && s.codec_name);

    if (!videoStream && !audioStream) {
      return { playable: false, error: 'ffprobe detected no decodable video or audio streams' };
    }
    if (config.requireVideoStream !== false && !videoStream) {
      return { playable: false, error: 'Audio-only stream rejected (no video track detected)' };
    }
    if (config.minLiveHeight > 0 && videoStream && Number.isFinite(videoStream.height) && videoStream.height > 0 && videoStream.height < config.minLiveHeight) {
      return { playable: false, error: `Video resolution ${videoStream.height}p below MIN_LIVE_HEIGHT=${config.minLiveHeight}p` };
    }

    // 3 & 4. Run bounded ffmpeg decode check strictly on local file.
    // Try strict -xerror first; if a live MPEG-TS sample only hits benign mid-GOP or
    // EOF-truncation warnings from the bounded cut, verify with +discardcorrupt that
    // at least one frame actually decodes cleanly with exit code 0.
    let decodeRes = await runBoundedProcess(
      config.ffmpegPath,
      [
        '-v', 'error',
        '-xerror',
        '-protocol_whitelist', 'file,pipe',
        '-i', samplePath,
        '-t', String(config.playbackDecodeSeconds),
        '-f', 'null',
        '-'
      ],
      config.playbackTimeoutMs
    );

    if (!decodeRes.ok && !decodeRes.timedOut && !decodeRes.signal) {
      const tolerantRes = await runBoundedProcess(
        config.ffmpegPath,
        [
          '-v', 'error',
          '-fflags', '+discardcorrupt',
          '-protocol_whitelist', 'file,pipe',
          '-i', samplePath,
          '-t', String(config.playbackDecodeSeconds),
          '-f', 'framecrc',
          '-'
        ],
        config.playbackTimeoutMs
      );
      const decodedFrames = tolerantRes.stdout
        .split(/\r?\n/)
        .filter((line) => line && !line.startsWith('#')).length;
      if (tolerantRes.ok && decodedFrames > 0) {
        decodeRes = tolerantRes;
      }
    }

    if (!decodeRes.ok) {
      return {
        playable: false,
        error: decodeRes.timedOut
          ? 'ffmpeg decode timed out'
          : `ffmpeg decode failed (code=${decodeRes.exitCode}, signal=${decodeRes.signal}): ${decodeRes.stderr || 'decode error'}`
      };
    }

    return {
      playable: true,
      resolution: videoStream ? formatResolution(videoStream.height) : null,
      videoCodec: videoStream?.codec_name || null,
      audioCodec: audioStream?.codec_name || null,
      verifiedAt: new Date().toISOString()
    };
  } catch (err) {
    return {
      playable: false,
      error: `Stage 4 failed: ${err.message}`
    };
  } finally {
    if (tmpDir) {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}
