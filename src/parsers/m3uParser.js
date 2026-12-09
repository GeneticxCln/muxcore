/**
 * Explicit M3U / HLS manifest classifier and IPTV M3U parser.
 * Distinguishes:
 *   - 'hls_master'  : #EXTM3U containing #EXT-X-STREAM-INF (variant playlists)
 *   - 'hls_media'   : #EXTM3U containing #EXT-X-TARGETDURATION or #EXT-X-MEDIA-SEQUENCE
 *   - 'iptv_m3u'    : #EXTM3U containing channel #EXTINF entries without HLS tags
 *   - 'empty_m3u'   : #EXTM3U with no valid entries/tags
 *   - 'not_m3u'     : does not start with #EXTM3U
 */
export function classifyM3uDocument(rawText) {
  if (!rawText || typeof rawText !== 'string') {
    return { format: 'not_m3u', variants: [], segments: [], initMapUri: null, hasEncryption: false };
  }

  const text = rawText.replace(/^\uFEFF/, '');
  const trimmed = text.trimStart();
  if (!trimmed.startsWith('#EXTM3U')) {
    return { format: 'not_m3u', variants: [], segments: [], initMapUri: null, hasEncryption: false };
  }

  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  let hasStreamInf = false;
  let hasHlsMediaTag = false;
  let hasExtInf = false;
  let hasEncryption = false;
  let initMapUri = null;
  const variants = [];
  const segments = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];

    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      hasStreamInf = true;
      const bwMatch = line.match(/BANDWIDTH=(\d+)/i);
      const resMatch = line.match(/RESOLUTION=(\d+x\d+)/i);
      // Next non-comment line is the variant URI
      for (let j = i + 1; j < lines.length; j += 1) {
        if (!lines[j].startsWith('#')) {
          variants.push({
            uri: lines[j],
            bandwidth: bwMatch ? Number.parseInt(bwMatch[1], 10) : 0,
            resolution: resMatch ? resMatch[1] : null
          });
          break;
        }
      }
      continue;
    }

    if (
      line.startsWith('#EXT-X-TARGETDURATION:') ||
      line.startsWith('#EXT-X-MEDIA-SEQUENCE:') ||
      line.startsWith('#EXT-X-PLAYLIST-TYPE:') ||
      line.startsWith('#EXT-X-PART:')
    ) {
      hasHlsMediaTag = true;
      continue;
    }

    if (line.startsWith('#EXT-X-MAP:')) {
      hasHlsMediaTag = true;
      const uriMatch = line.match(/URI="([^"]+)"/i);
      if (uriMatch && !initMapUri) initMapUri = uriMatch[1];
      continue;
    }

    if (line.startsWith('#EXT-X-KEY:')) {
      const methodMatch = line.match(/METHOD=([^,\s]+)/i);
      if (methodMatch && methodMatch[1].toUpperCase() !== 'NONE') {
        hasEncryption = true;
      }
      continue;
    }

    if (line.startsWith('#EXTINF:')) {
      hasExtInf = true;
      // Next non-comment line is the segment or channel URL
      for (let j = i + 1; j < lines.length; j += 1) {
        if (!lines[j].startsWith('#')) {
          segments.push(lines[j]);
          break;
        }
      }
    }
  }

  if (hasStreamInf) {
    return { format: 'hls_master', variants, segments: [], initMapUri, hasEncryption };
  }
  if (hasHlsMediaTag) {
    return { format: 'hls_media', variants: [], segments, initMapUri, hasEncryption };
  }
  if (hasExtInf && segments.length > 0) {
    return { format: 'iptv_m3u', variants: [], segments, initMapUri: null, hasEncryption: false };
  }
  return { format: 'empty_m3u', variants: [], segments: [], initMapUri: null, hasEncryption: false };
}

function extractExtInfAttributes(metaPart) {
  const attrs = {};
  const attrRegex = /([a-zA-Z0-9_-]+)="([^"]*)"/g;
  let match;
  while ((match = attrRegex.exec(metaPart)) !== null) {
    attrs[match[1].toLowerCase()] = match[2].trim();
  }
  return attrs;
}

function parseExtInfLine(line) {
  // Format: #EXTINF:<duration> [key="val" ...],Display Name
  // Find the comma outside of quoted attribute values
  let inQuotes = false;
  let splitIdx = -1;
  for (let i = 8; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (ch === ',' && !inQuotes) {
      splitIdx = i;
      break;
    }
  }

  const metaPart = splitIdx === -1 ? line.slice(8) : line.slice(8, splitIdx);
  const titlePart = splitIdx === -1 ? '' : line.slice(splitIdx + 1).trim();
  const attrs = extractExtInfAttributes(metaPart);

  return {
    rawName: titlePart || attrs['tvg-name'] || attrs['tvg-id'] || '',
    rawGroup: attrs['group-title'] || null,
    rawTvgId: attrs['tvg-id'] || null,
    rawTvgName: attrs['tvg-name'] || null,
    rawLogo: attrs['tvg-logo'] || null,
    rawCountry: attrs['tvg-country'] || null,
    rawLanguage: attrs['tvg-language'] || null
  };
}

function safeDecodeComponent(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function parseKodiPipeHeaders(rawUrl) {
  // Support optional Kodi/IPTV pipe syntax: https://example.com/a.m3u8|User-Agent=Foo&Referer=Bar
  const pipeIdx = rawUrl.indexOf('|');
  if (pipeIdx === -1) return { url: rawUrl, headers: {} };

  const url = rawUrl.slice(0, pipeIdx).trim();
  const headerPart = rawUrl.slice(pipeIdx + 1).trim();
  const headers = {};
  for (const pair of headerPart.split('&')) {
    const eq = pair.indexOf('=');
    if (eq === -1) continue;
    const key = safeDecodeComponent(pair.slice(0, eq).trim());
    const val = safeDecodeComponent(pair.slice(eq + 1).trim());
    if (key && val) headers[key] = val;
  }
  return { url, headers };
}

/**
 * Parses an IPTV M3U playlist string into raw source entries preserving original metadata and headers.
 */
export function parseIptvM3u(rawText, { sourceFile = null, maxEntries = Infinity } = {}) {
  const text = String(rawText || '').replace(/^\uFEFF/, '');
  const lines = text.split(/\r?\n/);
  const entries = [];

  let pendingMeta = null;
  let pendingHeaders = {};
  let pendingGroup = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line === '#EXTM3U' || line.startsWith('#EXTM3U ')) continue;

    if (line.startsWith('#EXTINF:')) {
      if (pendingMeta) {
        // Previous #EXTINF had no URL line; reset stale headers/group so they do not leak.
        pendingHeaders = {};
        pendingGroup = null;
      }
      pendingMeta = parseExtInfLine(line);
      continue;
    }

    if (line.startsWith('#EXTGRP:')) {
      pendingGroup = line.slice(8).trim() || null;
      continue;
    }

    if (line.startsWith('#EXTVLCOPT:')) {
      const opt = line.slice(11).trim();
      const eq = opt.indexOf('=');
      if (eq !== -1) {
        const key = opt.slice(0, eq).trim().toLowerCase();
        const val = opt.slice(eq + 1).trim();
        if (key === 'http-user-agent' && val) pendingHeaders['User-Agent'] = val;
        if ((key === 'http-referrer' || key === 'http-referer') && val) pendingHeaders.Referer = val;
      }
      continue;
    }

    if (line.startsWith('#EXTHTTP:')) {
      try {
        const parsed = JSON.parse(line.slice(9).trim());
        if (parsed && typeof parsed === 'object') {
          for (const [k, v] of Object.entries(parsed)) {
            if (typeof v === 'string' && v.trim()) pendingHeaders[k] = v.trim();
          }
        }
      } catch {
        // Ignore malformed #EXTHTTP JSON
      }
      continue;
    }

    if (line.startsWith('#')) continue;

    // Non-comment line: stream URL
    const { url, headers: pipeHeaders } = parseKodiPipeHeaders(line);
    if (!/^https?:\/\//i.test(url)) {
      pendingMeta = null;
      pendingHeaders = {};
      pendingGroup = null;
      continue;
    }

    const mergedHeaders = { ...pendingHeaders, ...pipeHeaders };
    const hasHeaders = Object.keys(mergedHeaders).length > 0;
    const fallbackName = deriveFallbackNameFromUrl(url, entries.length + 1);

    entries.push({
      url,
      sourceFile,
      rawName: (pendingMeta?.rawName || '').trim() || fallbackName,
      rawGroup: pendingMeta?.rawGroup || pendingGroup || null,
      rawTvgId: pendingMeta?.rawTvgId || null,
      rawTvgName: pendingMeta?.rawTvgName || null,
      rawLogo: pendingMeta?.rawLogo || null,
      rawCountry: pendingMeta?.rawCountry || null,
      rawLanguage: pendingMeta?.rawLanguage || null,
      headers: hasHeaders ? mergedHeaders : null
    });

    pendingMeta = null;
    pendingHeaders = {};
    pendingGroup = null;

    if (entries.length >= maxEntries) break;
  }

  return entries;
}

export function deriveFallbackNameFromUrl(rawUrl, index = 1) {
  try {
    const u = new URL(rawUrl);
    const segments = u.pathname.split('/').filter(Boolean);
    const last = segments[segments.length - 1];
    if (last) {
      const decoded = safeDecodeComponent(last);
      // Server scripts (e.g. Xtream /get.php) are not channel names and would collide
      // across distinct portals, so fall back to the hostname + index instead.
      const isServerScript = /\.(php|asp|aspx|cgi|jsp|html?)$/i.test(decoded);
      const cleaned = decoded
        .replace(/\.(m3u8?|ts|mp4|mkv|php|asp|aspx|cgi|jsp|html?)$/i, '')
        .replace(/[_-]+/g, ' ')
        .trim();
      if (!isServerScript && cleaned && cleaned.length >= 2 && !/^\d+$/.test(cleaned)) {
        return cleaned;
      }
    }
    return `${u.hostname} #${index}`;
  } catch {
    return `Channel ${index}`;
  }
}
