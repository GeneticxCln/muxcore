import { deriveFallbackNameFromUrl, parseIptvM3u } from './m3uParser.js';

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
  if (text.trimStart().startsWith('#EXTM3U')) {
    return parseIptvM3u(text, { sourceFile });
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

    // Pipe-delimited format: "Name | URL" or "Group | Name | URL"
    if (line.includes('|')) {
      const parts = line.split('|').map((p) => p.trim());
      const urlIdx = parts.findIndex((p) => /^https?:\/\//i.test(p));
      if (urlIdx !== -1) {
        const url = cleanExtractedUrl(parts[urlIdx]);
        let rawGroup = null;
        let rawName = '';
        if (urlIdx >= 2) {
          rawGroup = parts[0] || null;
          rawName = parts[1] || '';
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
          headers: null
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
  const hasHeader = lowerHeaders.includes('url') || lowerHeaders.includes('link') || lowerHeaders.includes('stream_url');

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
    let url = colMap.url >= 0 ? cols[colMap.url] : '';
    if (!url || !/^https?:\/\//i.test(url)) {
      // Fallback: find any column containing an http(s) URL
      url = cols.find((c) => /^https?:\/\//i.test(c)) || '';
    }
    if (!url) continue;

    const headers = {};
    if (colMap.userAgent >= 0 && cols[colMap.userAgent]) headers['User-Agent'] = cols[colMap.userAgent];
    if (colMap.referer >= 0 && cols[colMap.referer]) headers.Referer = cols[colMap.referer];

    const rawName = (colMap.name >= 0 ? cols[colMap.name] : '') || deriveFallbackNameFromUrl(url, entries.length + 1);
    entries.push({
      url: cleanExtractedUrl(url),
      sourceFile,
      rawName,
      rawGroup: (colMap.group >= 0 ? cols[colMap.group] : '') || null,
      rawTvgId: (colMap.tvgId >= 0 ? cols[colMap.tvgId] : '') || null,
      rawTvgName: null,
      rawLogo: (colMap.logo >= 0 ? cols[colMap.logo] : '') || null,
      headers: Object.keys(headers).length > 0 ? headers : null
    });
  }

  return entries;
}
