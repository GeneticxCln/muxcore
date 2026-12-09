import fs from 'node:fs/promises';
import path from 'node:path';
import { parseIptvM3u } from './m3uParser.js';
import { parseTextContent, parseCsvContent } from './textParser.js';
import { parseDocxFile } from './docxParser.js';

const SUPPORTED_EXTS = new Set(['.m3u', '.m3u8', '.txt', '.md', '.csv', '.docx']);
const IGNORED_BASENAMES = new Set(['readme.md', 'readme.txt']);

export function normalizeUrlKey(rawUrl) {
  try {
    const u = new URL(rawUrl.trim());
    u.hash = '';
    return u.toString();
  } catch {
    return String(rawUrl || '').trim();
  }
}

function isFallbackChannelName(name) {
  const s = String(name || '').trim();
  if (!s) return true;
  return /^Channel \d+$/i.test(s) || /^[a-z0-9.-]+\s+#\d+$/i.test(s);
}

/**
 * Deduplicates entries by normalized URL, keeping the richest raw metadata
 * if the same URL appears multiple times across doc/ files.
 */
export function deduplicateEntries(entries) {
  const byUrl = new Map();

  for (const item of entries) {
    const normalizedUrl = normalizeUrlKey(item.url);
    if (!normalizedUrl || !/^https?:\/\//i.test(normalizedUrl)) continue;

    const existing = byUrl.get(normalizedUrl);
    if (!existing) {
      byUrl.set(normalizedUrl, { ...item, url: normalizedUrl });
    } else {
      // Merge richer metadata without losing existing attributes
      if (isFallbackChannelName(existing.rawName) && item.rawName && !isFallbackChannelName(item.rawName)) {
        existing.rawName = item.rawName;
      }
      if (!existing.rawTvgId && item.rawTvgId) existing.rawTvgId = item.rawTvgId;
      if (!existing.rawTvgName && item.rawTvgName) existing.rawTvgName = item.rawTvgName;
      if (!existing.rawLogo && item.rawLogo) existing.rawLogo = item.rawLogo;
      if (!existing.rawGroup && item.rawGroup) existing.rawGroup = item.rawGroup;
      if (!existing.rawCountry && item.rawCountry) existing.rawCountry = item.rawCountry;
      if (!existing.rawLanguage && item.rawLanguage) existing.rawLanguage = item.rawLanguage;
      if (item.headers && typeof item.headers === 'object') {
        existing.headers = existing.headers
          ? { ...item.headers, ...existing.headers }
          : { ...item.headers };
      }
    }
  }

  return Array.from(byUrl.values());
}

/**
 * Decodes a text buffer, honouring UTF-8/UTF-16 byte-order marks.
 * Windows tools frequently export .txt/.m3u lists as UTF-16LE; reading those as UTF-8
 * yields NUL-interleaved mojibake and silently ingests zero channels.
 */
export function decodeTextBuffer(buffer) {
  if (!Buffer.isBuffer(buffer)) return String(buffer || '');

  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return buffer.subarray(3).toString('utf8');
  }
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return buffer.subarray(2).toString('utf16le');
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    const body = buffer.subarray(2, 2 + ((buffer.length - 2) & ~1));
    const swapped = Buffer.from(body);
    swapped.swap16();
    return swapped.toString('utf16le');
  }

  const text = buffer.toString('utf8');
  // BOM-less UTF-16 decodes as NUL-interleaved UTF-8; stripping NULs keeps bare URLs discoverable.
  return text.includes('\u0000') ? text.replace(/\u0000/g, '') : text;
}

async function readTextFile(filePath) {
  return decodeTextBuffer(await fs.readFile(filePath));
}

export async function parseDocFile(filePath, relName = path.basename(filePath)) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.m3u' || ext === '.m3u8') {
    const raw = await readTextFile(filePath);
    return parseIptvM3u(raw, { sourceFile: relName });
  }
  if (ext === '.csv') {
    const raw = await readTextFile(filePath);
    return parseCsvContent(raw, { sourceFile: relName });
  }
  if (ext === '.txt' || ext === '.md') {
    const raw = await readTextFile(filePath);
    return parseTextContent(raw, { sourceFile: relName });
  }
  if (ext === '.docx') {
    return parseDocxFile(filePath, { sourceFile: relName });
  }
  return [];
}

/**
 * Reads and parses all supported files in `docDir`.
 * Returns { snapshotComplete, filesParsed, fileErrors, rawCount, entries }.
 * If reading the directory or parsing any file fails, `snapshotComplete` is false
 * so downstream Phase B never falsely marks existing sources as missing.
 */
export async function loadDocDirectory(docDir) {
  let dirEntries;
  try {
    dirEntries = await fs.readdir(docDir, { withFileTypes: true });
  } catch (err) {
    return {
      snapshotComplete: false,
      filesParsed: [],
      fileErrors: [{ file: docDir, error: err.message }],
      rawCount: 0,
      entries: []
    };
  }

  const targetFiles = dirEntries
    .filter((d) => d.isFile())
    .map((d) => d.name)
    .filter((name) => {
      if (name.startsWith('.')) return false;
      if (IGNORED_BASENAMES.has(name.toLowerCase())) return false;
      return SUPPORTED_EXTS.has(path.extname(name).toLowerCase());
    })
    .sort((a, b) => a.localeCompare(b));

  const allRaw = [];
  const filesParsed = [];
  const fileErrors = [];

  for (const filename of targetFiles) {
    const fullPath = path.join(docDir, filename);
    try {
      const parsed = await parseDocFile(fullPath, filename);
      allRaw.push(...parsed);
      filesParsed.push({ file: filename, count: parsed.length });
    } catch (err) {
      fileErrors.push({ file: filename, error: err.message });
    }
  }

  const deduped = deduplicateEntries(allRaw);
  return {
    snapshotComplete: fileErrors.length === 0,
    filesParsed,
    fileErrors,
    rawCount: allRaw.length,
    entries: deduped
  };
}
