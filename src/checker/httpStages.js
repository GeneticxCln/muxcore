import { safeHttpRequest, SsrfError, stripSensitiveHeaders } from '../security/ssrf.js';
import { classifyM3uDocument } from '../parsers/m3uParser.js';
import { detectMediaContainer, looksLikeTextOrHtml } from './mpegts.js';

/**
 * Reads up to `maxBytes` from an undici response body within `timeoutMs`,
 * then cleanly destroys the stream without leaking sockets or emitting unhandled AbortError.
 */
export async function readBoundedBody(body, { maxBytes = 16384, timeoutMs = 5000 } = {}) {
  const chunks = [];
  let total = 0;
  let timedOut = false;
  let hitLimit = false;
  let errored = false;

  body.on('error', () => {});

  const timer = setTimeout(() => {
    timedOut = true;
    body.destroy();
  }, timeoutMs);

  try {
    for await (const chunk of body) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (buf.length === 0) continue;
      const remaining = maxBytes - total;
      if (remaining <= 0) {
        hitLimit = true;
        body.destroy();
        break;
      }
      if (buf.length > remaining) {
        chunks.push(buf.subarray(0, remaining));
        total += remaining;
        hitLimit = true;
        body.destroy();
        break;
      }
      chunks.push(buf);
      total += buf.length;
    }
  } catch (err) {
    // Ignore abort errors caused by our own intentional stop after reaching maxBytes
    if (!hitLimit && !timedOut) {
      if (total === 0) {
        throw err;
      }
      errored = true;
    }
  } finally {
    clearTimeout(timer);
    if (!body.destroyed) {
      body.destroy();
    }
  }

  return {
    buffer: Buffer.concat(chunks, total),
    timedOut,
    errored,
    truncated: hitLimit || timedOut || errored
  };
}

export function headersForOrigin(baseHeaders, sourceUrl, targetUrl) {
  try {
    if (new URL(sourceUrl).origin === new URL(targetUrl).origin) {
      return baseHeaders;
    }
  } catch {
    // Fall through to strip sensitive headers conservatively
  }
  return stripSensitiveHeaders(baseHeaders);
}

function parseVariantResolutionArea(resolution) {
  if (!resolution) return 0;
  const match = String(resolution).match(/(\d+)\s*x\s*(\d+)/i);
  if (!match) return 0;
  return Number.parseInt(match[1], 10) * Number.parseInt(match[2], 10);
}

function buildRequestHeaders(config, customHeaders) {
  return {
    'User-Agent': config.defaultUserAgent,
    Accept: '*/*',
    ...(customHeaders || {})
  };
}

function getHostnameSafe(urlStr) {
  try {
    return new URL(urlStr).hostname.toLowerCase();
  } catch {
    return 'invalid';
  }
}

function isLikelyM3uHeader(contentType, urlStr) {
  const ct = String(contentType || '').toLowerCase();
  if (ct.includes('mpegurl') || ct.includes('m3u')) return true;
  try {
    const pathname = new URL(urlStr).pathname.toLowerCase();
    return pathname.endsWith('.m3u8') || pathname.endsWith('.m3u');
  } catch {
    return false;
  }
}

/**
 * Executes Stages 1 -> 2 -> 3 for a single source URL using SSRF-protected, DNS-pinned HTTP.
 *
 * Returns:
 *   {
 *     stage: 'dead' | 'reachable' | 'valid_playlist' | 'valid_media',
 *     sourceType: 'unknown' | 'direct_media' | 'hls' | 'iptv_playlist',
 *     latencyMs: number | null,
 *     container?: string,
 *     error?: string,
 *     playlistText?: string,   // populated only when sourceType === 'iptv_playlist'
 *     finalUrl?: string,
 *     sampleTarget?: { kind: 'direct', url, headers } | { kind: 'hls', initUrl, segmentUrls, headers, hasEncryption }
 *   }
 */
export async function probeHttpStages(source, config, hostLimiter, ssrfOptions = {}) {
  const headers = buildRequestHeaders(config, source.headers);
  const ssrfOpts = {
    allowPrivateHosts: config.allowPrivateHosts,
    trustedPrivateCidrs: config.trustedPrivateCidrs,
    maxRedirects: config.maxRedirects,
    ...ssrfOptions
  };

  const primaryHost = getHostnameSafe(source.url);
  const started = Date.now();

  // ---- STAGE 1: Reachable URL ----
  let response;
  try {
    response = await hostLimiter.withHttpSlot(primaryHost, () =>
      safeHttpRequest(source.url, { headers, timeoutMs: config.httpTimeoutMs }, ssrfOpts)
    );
  } catch (err) {
    const code = err instanceof SsrfError ? err.code : (err.code || err.message);
    hostLimiter.recordOutcome(primaryHost, { ok: false, errorCode: code });
    return {
      stage: 'dead',
      sourceType: 'unknown',
      latencyMs: null,
      error: `${code}: ${err.message}`
    };
  }

  const latencyMs = Date.now() - started;

  if (response.statusCode < 200 || response.statusCode >= 300) {
    let geoHint = false;
    if (response.statusCode === 451) {
      geoHint = true;
    } else if (response.statusCode === 403) {
      const hdrGeo = String(
        response.headers['x-geo-block'] ||
          response.headers['x-geoblock'] ||
          response.headers['x-blocked-region'] ||
          ''
      );
      if (hdrGeo) {
        geoHint = true;
      } else {
        try {
          const snippet = await readBoundedBody(response.body, { maxBytes: 2048, timeoutMs: 1200 });
          const txt = snippet.buffer.toString('utf8');
          if (/\b(geo[- ]?block|not available in your (country|region|location)|restricted in your area)\b/i.test(txt)) {
            geoHint = true;
          }
        } catch {
          // ignore snippet read errors
        }
      }
    }
    response.body.on('error', () => {});
    if (!response.body.destroyed) response.body.destroy();
    hostLimiter.recordOutcome(primaryHost, { ok: false, statusCode: response.statusCode });
    return {
      stage: 'dead',
      sourceType: 'unknown',
      latencyMs,
      error: geoHint ? `Geoblocked (HTTP ${response.statusCode})` : `HTTP ${response.statusCode}`
    };
  }

  const contentType = String(response.headers['content-type'] || '');
  const expectM3u = isLikelyM3uHeader(contentType, response.finalUrl);
  const initialMaxBytes = expectM3u ? config.remoteM3uMaxBytes : config.mediaSniffBytes;

  let readResult;
  try {
    readResult = await readBoundedBody(response.body, {
      maxBytes: initialMaxBytes,
      timeoutMs: config.httpTimeoutMs
    });
  } catch (err) {
    hostLimiter.recordOutcome(primaryHost, { ok: false, errorCode: err.code || 'BODY_READ_ERROR' });
    return {
      stage: 'dead',
      sourceType: 'unknown',
      latencyMs,
      error: `Body read failed: ${err.message}`
    };
  }

  let buf = readResult.buffer;
  if (buf.length === 0) {
    hostLimiter.recordOutcome(primaryHost, { ok: false, errorCode: 'EMPTY_BODY' });
    return {
      stage: 'dead',
      sourceType: 'unknown',
      latencyMs,
      error: 'HTTP 200 returned empty body'
    };
  }

  // Reject HTML pages disguised as HTTP 200 right at Stage 1
  if (looksLikeTextOrHtml(buf)) {
    hostLimiter.recordOutcome(primaryHost, { ok: false, errorCode: 'HTML_200' });
    return {
      stage: 'dead',
      sourceType: 'unknown',
      latencyMs,
      error: 'HTTP 200 returned HTML/JSON/XML instead of playlist or media'
    };
  }

  hostLimiter.recordOutcome(primaryHost, { ok: true, statusCode: response.statusCode, latencyMs });

  // Playlists served from extension-less endpoints (e.g. Xtream /get.php) often use a
  // generic Content-Type, so Stage 1 sniffs only 16 KB. If that head is #EXTM3U, re-fetch
  // with the playlist budget instead of refusing to expand a merely truncated playlist.
  let finalUrl = response.finalUrl;
  let playlistTruncated = readResult.truncated || readResult.timedOut || readResult.errored;
  const sniffHead = buf.subarray(0, Math.min(32, buf.length)).toString('utf8').replace(/^\uFEFF/, '').trimStart();
  if (!expectM3u && readResult.truncated && sniffHead.startsWith('#EXTM3U')) {
    try {
      const retry = await hostLimiter.withHttpSlot(primaryHost, () =>
        safeHttpRequest(source.url, { headers, timeoutMs: config.httpTimeoutMs }, ssrfOpts)
      );
      if (retry.statusCode >= 200 && retry.statusCode < 300) {
        const fullRead = await readBoundedBody(retry.body, {
          maxBytes: config.remoteM3uMaxBytes,
          timeoutMs: config.httpTimeoutMs
        });
        if (fullRead.buffer.length > buf.length) {
          buf = fullRead.buffer;
          finalUrl = retry.finalUrl;
          playlistTruncated = fullRead.truncated || fullRead.timedOut || fullRead.errored;
        }
      } else {
        retry.body.on('error', () => {});
        retry.body.destroy();
        hostLimiter.recordOutcome(primaryHost, { ok: false, statusCode: retry.statusCode });
      }
    } catch (err) {
      const code = err instanceof SsrfError ? err.code : (err.code || err.message);
      hostLimiter.recordOutcome(primaryHost, { ok: false, errorCode: code });
      // Keep the successfully sniffed head when the playlist re-fetch fails.
    }
  }

  // ---- STAGE 2: Explicit Playlist vs Direct Media Classification ----
  const headText = buf.subarray(0, Math.min(32, buf.length)).toString('utf8').replace(/^\uFEFF/, '').trimStart();
  const isM3u = headText.startsWith('#EXTM3U');

  if (!isM3u) {
    // Direct Media URL -> skip playlist parsing and proceed directly to Stage 3
    const mediaCheck = detectMediaContainer(buf, contentType);
    if (!mediaCheck.valid) {
      return {
        stage: 'reachable',
        sourceType: 'direct_media',
        latencyMs,
        finalUrl,
        error: mediaCheck.reason
      };
    }

    return {
      stage: 'valid_media',
      sourceType: 'direct_media',
      latencyMs,
      container: mediaCheck.container,
      finalUrl,
      sampleTarget: {
        kind: 'direct',
        // Use source.url (not finalUrl) so Stage 4 gets a fresh redirect/session token
        // when providers issue short-lived edge redirect URLs.
        url: source.url,
        fallbackUrl: finalUrl,
        sourceOrigin: new URL(source.url).origin,
        headers
      }
    };
  }

  // It IS an #EXTM3U document -> classify explicitly
  const playlistText = buf.toString('utf8');
  const classified = classifyM3uDocument(playlistText);

  if (classified.format === 'empty_m3u' || classified.format === 'not_m3u') {
    return {
      stage: 'reachable',
      sourceType: 'unknown',
      latencyMs,
      finalUrl,
      error: 'M3U header present but no valid playlist entries or HLS tags'
    };
  }

  // Explicit IPTV M3U playlist (NOT a playable HLS stream itself!)
  if (classified.format === 'iptv_m3u') {
    return {
      stage: 'valid_playlist',
      sourceType: 'iptv_playlist',
      latencyMs,
      finalUrl,
      playlistText,
      truncated: playlistTruncated
    };
  }

  // HLS Master Playlist -> resolve a variant media playlist (SSRF-validated)
  let mediaPlaylistUrl = finalUrl;
  let mediaPlaylistText = playlistText;
  let mediaClass = classified;

  if (classified.format === 'hls_master') {
    if (classified.variants.length === 0) {
      return {
        stage: 'reachable',
        sourceType: 'hls',
        latencyMs,
        finalUrl,
        error: 'HLS master playlist contains no variant URIs'
      };
    }

    // Prefer the highest-resolution / highest-bandwidth variant so Stage 4 reports
    // the stream's true top quality and avoids audio-only fallback variants.
    const sortedVariants = [...classified.variants].sort((a, b) => {
      const areaDiff = parseVariantResolutionArea(b.resolution) - parseVariantResolutionArea(a.resolution);
      if (areaDiff !== 0) return areaDiff;
      return (b.bandwidth || 0) - (a.bandwidth || 0);
    });
    const chosen = sortedVariants[0];
    try {
      mediaPlaylistUrl = new URL(chosen.uri, finalUrl).toString();
    } catch {
      return {
        stage: 'reachable',
        sourceType: 'hls',
        latencyMs,
        error: `Invalid HLS variant URI: ${chosen.uri}`
      };
    }

    const variantHost = getHostnameSafe(mediaPlaylistUrl);
    const variantHeaders = headersForOrigin(headers, source.url, mediaPlaylistUrl);
    let varRes;
    try {
      varRes = await hostLimiter.withHttpSlot(variantHost, () =>
        safeHttpRequest(mediaPlaylistUrl, { headers: variantHeaders, timeoutMs: config.httpTimeoutMs }, ssrfOpts)
      );
    } catch (err) {
      const code = err instanceof SsrfError ? err.code : (err.code || err.message);
      hostLimiter.recordOutcome(variantHost, { ok: false, errorCode: code });
      return {
        stage: 'reachable',
        sourceType: 'hls',
        latencyMs,
        error: `HLS variant fetch failed (${code}): ${err.message}`
      };
    }

    if (varRes.statusCode < 200 || varRes.statusCode >= 300) {
      varRes.body.on('error', () => {});
      varRes.body.destroy();
      hostLimiter.recordOutcome(variantHost, { ok: false, statusCode: varRes.statusCode });
      return {
        stage: 'reachable',
        sourceType: 'hls',
        latencyMs,
        error: `HLS variant returned HTTP ${varRes.statusCode}`
      };
    }

    let varBody;
    try {
      varBody = await readBoundedBody(varRes.body, {
        maxBytes: config.remoteM3uMaxBytes,
        timeoutMs: config.httpTimeoutMs
      });
    } catch (err) {
      hostLimiter.recordOutcome(variantHost, { ok: false, errorCode: err.code || 'BODY_READ_ERROR' });
      return {
        stage: 'reachable',
        sourceType: 'hls',
        latencyMs,
        error: `HLS variant body read failed: ${err.message}`
      };
    }
    mediaPlaylistUrl = varRes.finalUrl;
    mediaPlaylistText = varBody.buffer.toString('utf8');
    mediaClass = classifyM3uDocument(mediaPlaylistText);
    if (mediaClass.format !== 'hls_media') {
      return {
        stage: 'reachable',
        sourceType: 'hls',
        latencyMs,
        error: `Resolved HLS variant was not a valid HLS media playlist (${mediaClass.format})`
      };
    }
  }

  // HLS Media Playlist -> validate segments exist
  if (mediaClass.segments.length === 0) {
    return {
      stage: 'reachable',
      sourceType: 'hls',
      latencyMs,
      finalUrl: mediaPlaylistUrl,
      error: 'HLS media playlist contains zero segments'
    };
  }

  let initUrl = null;
  if (mediaClass.initMapUri) {
    try {
      initUrl = new URL(mediaClass.initMapUri, mediaPlaylistUrl).toString();
    } catch {
      initUrl = null;
    }
  }

  const segmentUrls = [];
  for (const seg of mediaClass.segments.slice(0, 2)) {
    try {
      segmentUrls.push(new URL(seg, mediaPlaylistUrl).toString());
    } catch {
      // Ignore malformed segment entry
    }
  }

  if (segmentUrls.length === 0) {
    return {
      stage: 'reachable',
      sourceType: 'hls',
      latencyMs,
      finalUrl: mediaPlaylistUrl,
      error: 'HLS media playlist had no valid segment URLs'
    };
  }

  if (mediaClass.hasEncryption) {
    const isDrm =
      /METHOD=SAMPLE-AES|com\.apple\.streamingkeydelivery|urn:uuid:edef8ba9|widevine|playready|fairplay/i.test(
        mediaPlaylistText
      );
    return {
      stage: 'valid_playlist',
      sourceType: 'hls',
      latencyMs,
      finalUrl: mediaPlaylistUrl,
      error: isDrm
        ? 'DRM protected (Widevine/FairPlay/SAMPLE-AES)'
        : 'Encrypted HLS (#EXT-X-KEY) cannot be verified without external key access'
    };
  }

  // ---- STAGE 3: Valid Media Response (fetch first segment or init map via SSRF guard) ----
  const sniffTargetUrl = initUrl || segmentUrls[0];
  const segHost = getHostnameSafe(sniffTargetUrl);
  const segHeaders = headersForOrigin(headers, source.url, sniffTargetUrl);

  let segRes;
  try {
    segRes = await hostLimiter.withHttpSlot(segHost, () =>
      safeHttpRequest(sniffTargetUrl, { headers: segHeaders, timeoutMs: config.httpTimeoutMs }, ssrfOpts)
    );
  } catch (err) {
    const code = err instanceof SsrfError ? err.code : (err.code || err.message);
    hostLimiter.recordOutcome(segHost, { ok: false, errorCode: code });
    return {
      stage: 'valid_playlist',
      sourceType: 'hls',
      latencyMs,
      finalUrl: mediaPlaylistUrl,
      error: `HLS segment fetch failed (${code}): ${err.message}`
    };
  }

  if (segRes.statusCode < 200 || segRes.statusCode >= 300) {
    segRes.body.on('error', () => {});
    segRes.body.destroy();
    hostLimiter.recordOutcome(segHost, { ok: false, statusCode: segRes.statusCode });
    return {
      stage: 'valid_playlist',
      sourceType: 'hls',
      latencyMs,
      finalUrl: mediaPlaylistUrl,
      error: `HLS segment returned HTTP ${segRes.statusCode}`
    };
  }

  let segRead;
  try {
    segRead = await readBoundedBody(segRes.body, {
      maxBytes: config.mediaSniffBytes,
      timeoutMs: config.httpTimeoutMs
    });
  } catch (err) {
    hostLimiter.recordOutcome(segHost, { ok: false, errorCode: err.code || 'BODY_READ_ERROR' });
    return {
      stage: 'valid_playlist',
      sourceType: 'hls',
      latencyMs,
      finalUrl: mediaPlaylistUrl,
      error: `HLS segment body read failed: ${err.message}`
    };
  }
  const segCheck = detectMediaContainer(segRead.buffer, segRes.headers['content-type'] || '');

  if (!segCheck.valid) {
    return {
      stage: 'valid_playlist',
      sourceType: 'hls',
      latencyMs,
      finalUrl: mediaPlaylistUrl,
      error: `HLS segment invalid media: ${segCheck.reason}`
    };
  }

  hostLimiter.recordOutcome(segHost, { ok: true, statusCode: segRes.statusCode });

  return {
    stage: 'valid_media',
    sourceType: 'hls',
    latencyMs,
    container: segCheck.container,
    finalUrl: mediaPlaylistUrl,
    sampleTarget: {
      kind: 'hls',
      sourceUrl: source.url,
      playlistUrl: mediaPlaylistUrl,
      initUrl,
      segmentUrls,
      sourceOrigin: new URL(source.url).origin,
      headers
    }
  };
}
