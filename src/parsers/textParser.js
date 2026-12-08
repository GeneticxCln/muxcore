import { deriveFallbackNameFromUrl, parseIptvM3u, parseKodiPipeHeaders } from './m3uParser.js';

const URL_REGEX = /https?:\/\/[^\s<>"'`)\]]+/gi;

function cleanExtractedUrl(u) {
  return u.replace(/[.,;:!?]+$/, '');
}

/**
 * Parses .txt / .md files containing either:
 *   - embedded #EXTM3U content
 *   - "Group | Channel Name | https://..."
 *   - "Channel Name | https://..."
 *   - Markdown links "[Channel Name](https://...)"
 *   - Bare URLs (one or more per line)
 */
export function parseTextContent(rawText, { sourceFile = null } = {}) {
  const text = String(rawText || '').replace(/^\uFEFF/, '');
  const m3uMatch = text.match(/(?:^|\r?\n)[ \t]*#EXTM3U\b/);
  if (m3uMatch) {
    const startIdx = m3uMatch.index + (m3uMatch[0].startsWith('\n') || m3uMatch[0].startsWith('\r') ? m3uMatch[0].indexOf('#EXTM3U') : 0);
    const prefix = text.slice(0, startIdx).trim();
    const m3uEntries = parseIptvM3u(text.slice(startIdx), { sourceFile });
    if (!prefix) return m3uEntries;
    const prefixEntries = parseTextContent(prefix, { sourceFile });
    return [...prefixEntries, ...m3uEntries];
  }

  const entries = [];
  const lines = text.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;

    // Markdown link format: [Title](https://...)
    const mdMatch = line.match(/^[-*]?\s*\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/i);
    if (mdMatch) {
      entries.push({
        url: cleanExtractedUrl(mdMatch[2]),
        sourceFile,
        rawName: mdMatch[1].trim(),
        rawGroup: null,
        rawTvgId: null,
        rawTvgName: null,
        rawLogo: null,
        headers: null
      });
      continue;
    }

    // Pipe-delimited format: "Name | URL", "Group | Name | URL", or Kodi pipe headers "URL|Key=Val&..."
    if (line.includes('|')) {
      const parts = line.split('|').map((p) => p.trim());
      const urlIdx = parts.findIndex((p) => /^https?:\/\//i.test(p));
      if (urlIdx !== -1) {
        let urlPart = parts[urlIdx];
        let headers = null;
        // Preserve Kodi pipe headers trailing after the URL (e.g. https://.../a.m3u8|User-Agent=VLC&Referer=...)
        const tailParts = parts.slice(urlIdx + 1).filter(Boolean);
        if (tailParts.length > 0 && tailParts[0].includes('=') && !/^https?:\/\//i.test(tailParts[0])) {
          const parsedPipe = parseKodiPipeHeaders(`${urlPart}|${tailParts.join('|')}`);
          urlPart = parsedPipe.url;
          if (Object.keys(parsedPipe.headers).length > 0) {
            headers = parsedPipe.headers;
          }
        }
        const url = cleanExtractedUrl(urlPart);
        let rawGroup = null;
        let rawName = '';
        if (urlIdx >= 2) {
          rawGroup = parts[0] || null;
          rawName = parts.slice(1, urlIdx).filter(Boolean).join(' | ');
        } else if (urlIdx === 1) {
          rawName = parts[0] || '';
        }
        entries.push({
          url,
          sourceFile,
          rawName: rawName || deriveFallbackNameFromUrl(url, entries.length + 1),
          rawGroup,
          rawTvgId: null,
          rawTvgName: null,
          rawLogo: null,
          headers
        });
        continue;
      }
    }

    // Fallback: extract any bare http(s) URLs on the line
    const matches = line.match(URL_REGEX);
    if (matches) {
      for (const m of matches) {
        const url = cleanExtractedUrl(m);
        entries.push({
          url,
          sourceFile,
          rawName: deriveFallbackNameFromUrl(url, entries.length + 1),
          rawGroup: null,
          rawTvgId: null,
          rawTvgName: null,
          rawLogo: null,
          headers: null
        });
      }
    }
  }

  return entries;
}

function parseCsvLine(line) {
  const fields = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      fields.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current.trim());
  return fields;
}

export function parseCsvContent(rawText, { sourceFile = null } = {}) {
  const text = String(rawText || '').replace(/^\uFEFF/, '');
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) return [];

  const firstRow = parseCsvLine(lines[0]);
  const lowerHeaders = firstRow.map((h) => h.toLowerCase().replace(/[\s-]+/g, '_'));
  const hasHeader =
    lowerHeaders.includes('url') ||
    lowerHeaders.includes('link') ||
    lowerHeaders.includes('stream_url') ||
    lowerHeaders.includes('href');

  const colMap = {
    url: hasHeader ? lowerHeaders.findIndex((h) => ['url', 'link', 'stream_url', 'href'].includes(h)) : 1,
    name: hasHeader ? lowerHeaders.findIndex((h) => ['name', 'title', 'channel', 'channel_name'].includes(h)) : 0,
    group: hasHeader ? lowerHeaders.findIndex((h) => ['group', 'group_title', 'category', 'genre'].includes(h)) : 2,
    logo: hasHeader ? lowerHeaders.findIndex((h) => ['logo', 'tvg_logo', 'poster'].includes(h)) : 3,
    tvgId: hasHeader ? lowerHeaders.findIndex((h) => ['tvg_id', 'epg_id'].includes(h)) : -1,
    userAgent: hasHeader ? lowerHeaders.findIndex((h) => ['user_agent', 'ua'].includes(h)) : -1,
    referer: hasHeader ? lowerHeaders.findIndex((h) => ['referer', 'referrer'].includes(h)) : -1
  };

  const startIdx = hasHeader ? 1 : 0;
  const entries = [];

  for (let i = startIdx; i < lines.length; i += 1) {
    const cols = parseCsvLine(lines[i]);
    let urlColIdx = colMap.url;
    let url = urlColIdx >= 0 ? cols[urlColIdx] : '';
    if (!url || !/^https?:\/\//i.test(url)) {
      // Fallback: find any column containing an http(s) URL
      urlColIdx = cols.findIndex((c) => /^https?:\/\//i.test(c));
      url = urlColIdx >= 0 ? cols[urlColIdx] : '';
    }
    if (!url) continue;

    const headers = {};
    if (colMap.userAgent >= 0 && cols[colMap.userAgent]) headers['User-Agent'] = cols[colMap.userAgent];
    if (colMap.referer >= 0 && cols[colMap.referer]) headers.Referer = cols[colMap.referer];

    let nameCandidate = colMap.name >= 0 && colMap.name !== urlColIdx ? cols[colMap.name] : '';
    if (!nameCandidate && !hasHeader) {
      nameCandidate = cols.find((c, idx) => idx !== urlColIdx && c && !/^https?:\/\//i.test(c)) || '';
    }
    const rawName = nameCandidate || deriveFallbackNameFromUrl(url, entries.length + 1);
    const rawGroup = (colMap.group >= 0 && colMap.group !== urlColIdx ? cols[colMap.group] : '') || null;
    entries.push({
      url: cleanExtractedUrl(url),
      sourceFile,
      rawName,
      rawGroup,
      rawTvgId: (colMap.tvgId >= 0 ? cols[colMap.tvgId] : '') || null,
      rawTvgName: null,
      rawLogo: (colMap.logo >= 0 ? cols[colMap.logo] : '') || null,
      headers: Object.keys(headers).length > 0 ? headers : null
    });
  }

  return entries;
}
