import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from './db/database.js';
import { AddonRepository } from './db/repository.js';
import { SourceScanner } from './checker/scanner.js';
import { loadDocDirectory } from './parsers/index.js';
import { pickBestPerChannel, renderPlaylist } from './docRegenerator.js';

export const SUPPORTED_DOC_EXTS = new Set(['.m3u', '.m3u8', '.txt', '.md', '.csv', '.docx']);

function isPortalLikeUrl(url) {
  return /\/get\.php/i.test(url) || /\/player_api\.php/i.test(url);
}

function parseResolutionHeight(resolution) {
  const match = String(resolution || '').match(/(\d{3,4})p/i) || String(resolution || '').match(/x(\d{3,4})/i);
  return match ? Number.parseInt(match[1], 10) : 0;
}

function cleanTextField(value) {
  return String(value ?? '')
    .replace(/[\r\n\t|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseHeadersJson(headersJson) {
  if (!headersJson) return null;
  try {
    const parsed = JSON.parse(headersJson);
    if (!parsed || typeof parsed !== 'object') return null;
    const clean = {};
    for (const [k, v] of Object.entries(parsed)) {
      const key = String(k || '').replace(/[\r\n]+/g, '').trim();
      const val = String(v ?? '').replace(/[\r\n]+/g, '').trim();
      if (key && val) clean[key] = val;
    }
    return Object.keys(clean).length > 0 ? clean : null;
  } catch {
    return null;
  }
}

/**
 * Generates a safe, non-colliding output filename like "my-links-working.m3u".
 */
export function buildWorkingDocFilename(inputFilename, format = 'm3u') {
  const ext = format === 'txt' ? '.txt' : '.m3u';
  const base = path.basename(String(inputFilename || 'working-links'));
  const rawStem = base.slice(0, base.length - path.extname(base).length);
  const stripped = rawStem.replace(/-working$/i, '');
  const safeStem = stripped
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 80) || 'working-links';
  return `${safeStem}-working${ext}`;
}

/**
 * Renders verified working streams as either a rich #EXTM3U playlist or clean
 * pipe-delimited .txt ("Group | Name | URL") that can be re-ingested directly.
 */
export function renderWorkingDoc(rows, { format = 'm3u' } = {}) {
  if (format !== 'txt') {
    return renderPlaylist(rows);
  }

  const byUrl = new Map();
  for (const row of rows) {
    if (!byUrl.has(row.url)) byUrl.set(row.url, row);
  }
  const entries = [...byUrl.values()];
  const bad = entries.filter((row) => !/^https?:\/\//i.test(row.url) || /[\s"]/.test(row.url));
  if (bad.length > 0) {
    throw new Error(`${bad.length} playable URLs contain whitespace/quotes or are not http(s); refusing to write`);
  }

  const lines = [
    `# Verified working streams generated ${new Date().toISOString()}`,
    `# Format: Group | Channel Name | Stream URL`
  ];
  const channels = new Set();
  const groups = new Set();

  for (const row of entries) {
    const name = cleanTextField(row.raw_name) || cleanTextField(row.display_name) || 'Unnamed channel';
    const group = cleanTextField(row.group_name) || cleanTextField(row.raw_group) || 'General';
    let urlOut = row.url;
    const headers = parseHeadersJson(row.headers_json);
    if (headers) {
      const pipeParts = Object.entries(headers).map(([k, v]) => `${k}=${encodeURIComponent(v)}`);
      if (pipeParts.length > 0) urlOut = `${urlOut}|${pipeParts.join('&')}`;
    }
    lines.push(`${group} | ${name} | ${urlOut}`);
    channels.add(row.channel_id);
    groups.add(group);
  }

  return {
    content: `${lines.join('\n')}\n`,
    streams: entries.length,
    channels: channels.size,
    groups: groups.size
  };
}

function writeAtomic(targetPath, content) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const existing = fs.existsSync(targetPath) ? fs.readFileSync(targetPath, 'utf8') : null;
  if (existing === content) {
    return { unchanged: true, bytes: Buffer.byteLength(content) };
  }
  const tmpPath = `${targetPath}.tmp-${process.pid}-${Date.now()}`;
  try {
    fs.writeFileSync(tmpPath, content, 'utf8');
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup failure
    }
    throw err;
  }
  return { unchanged: false, bytes: Buffer.byteLength(content) };
}

function filterPlayableRows(rows, config) {
  return rows.filter((row) => {
    if (isPortalLikeUrl(row.url)) return false;
    if (config.requireVideoStream && (!row.video_codec || !String(row.video_codec).trim())) {
      return false;
    }
    if (config.minLiveHeight > 0) {
      const h = parseResolutionHeight(row.resolution);
      if (h > 0 && h < config.minLiveHeight) return false;
    }
    return true;
  });
}

/**
 * Selects verified active playable streams attributed to their root local doc
 * filename (including streams expanded from remote M3U / Xtream URLs inside that doc).
 */
export function selectPlayableSourcesByDocFile(db) {
  return db
    .prepare(`
      WITH RECURSIVE doc_tree(id, root_file) AS (
        SELECT id, COALESCE(source_file, 'doc.m3u')
        FROM sources
        WHERE origin_type = 'local_doc' AND present_in_doc = 1
        UNION
        SELECT s.id, dt.root_file
        FROM sources s
        JOIN doc_tree dt ON s.parent_source_id = dt.id
        WHERE s.origin_type = 'remote_m3u' AND s.present_in_doc = 1
      )
      SELECT dt.root_file,
             s.id, s.channel_id, s.url, s.raw_name, s.raw_group,
             s.raw_tvg_id, s.raw_tvg_name, s.raw_logo, s.headers_json,
             s.latency_ms, s.resolution, s.video_codec, s.consecutive_failures,
             c.display_name, c.group_name, c.logo_url
      FROM sources s
      JOIN channels c ON c.id = s.channel_id
      JOIN doc_tree dt ON dt.id = s.id
      WHERE s.is_active = 1
        AND s.stage = 'playable'
        AND s.source_type != 'iptv_playlist'
      ORDER BY dt.root_file COLLATE NOCASE ASC,
               c.group_name COLLATE NOCASE ASC,
               c.display_name COLLATE NOCASE ASC,
               s.id ASC
    `)
    .all();
}

/**
 * Generates clean per-doc working link files into `doc/working/` from the live
 * database after a committed scan, without overwriting any original files in `doc/`.
 */
export function generateWorkingDocsFromDb({
  db,
  config,
  outputDir = null,
  format = 'm3u',
  onePerChannel = false
} = {}) {
  const targetDir = outputDir || config.workingDocsDir || path.join(config.docDir, 'working');
  const allRows = filterPlayableRows(selectPlayableSourcesByDocFile(db), config);

  const byFile = new Map();
  for (const row of allRows) {
    const key = path.basename(row.root_file || 'doc.m3u');
    if (!byFile.has(key)) byFile.set(key, []);
    byFile.get(key).push(row);
  }

  const generated = [];
  for (const [sourceFile, rows] of byFile.entries()) {
    const selected = onePerChannel ? pickBestPerChannel(rows) : rows;
    if (selected.length === 0) continue;
    const rendered = renderWorkingDoc(selected, { format });
    const outputFile = buildWorkingDocFilename(sourceFile, format);
    const outputPath = path.join(targetDir, outputFile);
    const writeRes = writeAtomic(outputPath, rendered.content);
    generated.push({
      sourceFile,
      outputFile,
      outputPath,
      relativeOutput: path.relative(config.rootDir, outputPath) || outputPath,
      streams: rendered.streams,
      channels: rendered.channels,
      groups: rendered.groups,
      bytes: writeRes.bytes,
      unchanged: writeRes.unchanged
    });
  }

  return {
    outputDir: targetDir,
    generated
  };
}

/**
 * Lists generated working docs currently stored in `doc/working/`.
 */
export function listWorkingDocs(workingDocsDir) {
  try {
    if (!fs.existsSync(workingDocsDir)) return [];
    return fs.readdirSync(workingDocsDir, { withFileTypes: true })
      .filter((d) => d.isFile() && !d.name.startsWith('.') && !/\.tmp-\d+/i.test(d.name))
      .map((d) => {
        const full = path.join(workingDocsDir, d.name);
        const stat = fs.statSync(full);
        let linkCount = 0;
        try {
          const text = fs.readFileSync(full, 'utf8');
          for (const line of text.split(/\r?\n/)) {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith('#')) continue;
            if (/https?:\/\//i.test(trimmed)) linkCount += 1;
          }
        } catch {
          linkCount = 0;
        }
        return {
          name: d.name,
          size: stat.size,
          linkCount,
          mtime: stat.mtime.toISOString()
        };
      })
      .sort((a, b) => b.mtime.localeCompare(a.mtime));
  } catch {
    return [];
  }
}

/**
 * Scans a single doc file (either from `inputPath` on disk or from an uploaded
 * Buffer/string `content` + `filename`) through the full 4-stage verification
 * pipeline in an isolated in-memory database, then writes a brand-new clean doc
 * containing ONLY the verified working links.
 */
export async function scanDocToWorkingFile({
  inputPath = null,
  content = null,
  filename = null,
  config,
  outputPath = null,
  outputDir = null,
  format = 'm3u',
  onePerChannel = false,
  ssrfOptions = {},
  onProgress = null
} = {}) {
  const startedMs = Date.now();
  const normalizedFormat = format === 'txt' ? 'txt' : 'm3u';

  if (!inputPath && content == null) {
    throw new Error('Provide either inputPath or content to scan');
  }

  const rawName = filename || (inputPath ? path.basename(inputPath) : 'uploaded-links.txt');
  const safeBase = path.basename(String(rawName).trim() || 'uploaded-links.txt');
  const ext = path.extname(safeBase).toLowerCase();
  if (!SUPPORTED_DOC_EXTS.has(ext)) {
    throw new Error(`Unsupported file extension "${ext || '(none)'}". Supported: ${[...SUPPORTED_DOC_EXTS].join(', ')}`);
  }

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stremio-doc-clean-'));
  let db = null;
  let progressTimer = null;

  try {
    const stagedPath = path.join(tempDir, safeBase);
    if (inputPath) {
      if (!fs.existsSync(inputPath)) {
        throw new Error(`Input file not found: ${inputPath}`);
      }
      fs.copyFileSync(inputPath, stagedPath);
    } else if (Buffer.isBuffer(content)) {
      fs.writeFileSync(stagedPath, content);
    } else {
      fs.writeFileSync(stagedPath, String(content), 'utf8');
    }

    const parsed = await loadDocDirectory(tempDir);
    if (!parsed.snapshotComplete && parsed.fileErrors.length > 0) {
      throw new Error(`Failed to parse ${safeBase}: ${parsed.fileErrors[0].error}`);
    }

    const parsedLinks = parsed.entries.length;
    if (parsedLinks === 0) {
      return {
        inputFile: safeBase,
        written: false,
        outputPath: null,
        outputFile: null,
        relativeOutput: null,
        format: normalizedFormat,
        onePerChannel: Boolean(onePerChannel),
        parsedLinks: 0,
        testedUrls: 0,
        workingStreams: 0,
        workingChannels: 0,
        groups: 0,
        deadOrRejected: 0,
        bytes: 0,
        durationMs: Date.now() - startedMs,
        generatedAt: new Date().toISOString(),
        message: 'No HTTP(S) links were found in this document.'
      };
    }

    const isolatedConfig = {
      ...config,
      docDir: tempDir,
      dbPath: ':memory:',
      autoRegenerateDoc: false,
      autoGenerateWorkingDocs: false
    };

    db = openDatabase(':memory:');
    const repo = new AddonRepository(db, isolatedConfig);
    const scanner = new SourceScanner(repo, isolatedConfig, ssrfOptions);

    if (typeof onProgress === 'function') {
      progressTimer = setInterval(() => {
        onProgress(scanner.getLiveProgress());
      }, 250);
      progressTimer.unref();
    }

    const scanSummary = await scanner.runScan({ trigger: 'manual', includeRecentlyDead: true });
    if (typeof onProgress === 'function') {
      onProgress(scanner.getLiveProgress());
    }

    const rows = filterPlayableRows(selectPlayableSourcesByDocFile(db), isolatedConfig);
    const selectedRows = onePerChannel ? pickBestPerChannel(rows) : rows;
    const testedUrls = scanSummary.counts?.tested ?? parsedLinks;

    if (selectedRows.length === 0) {
      return {
        inputFile: safeBase,
        written: false,
        outputPath: null,
        outputFile: null,
        relativeOutput: null,
        format: normalizedFormat,
        onePerChannel: Boolean(onePerChannel),
        parsedLinks,
        testedUrls,
        workingStreams: 0,
        workingChannels: 0,
        groups: 0,
        deadOrRejected: testedUrls,
        bytes: 0,
        durationMs: Date.now() - startedMs,
        generatedAt: new Date().toISOString(),
        message: `Scanned ${testedUrls} link(s) from ${safeBase}, but 0 passed Stage 4 playback verification.`
      };
    }

    const rendered = renderWorkingDoc(selectedRows, { format: normalizedFormat });
    const targetDir = outputDir || config.workingDocsDir || path.join(config.docDir, 'working');
    const outputFile = outputPath ? path.basename(outputPath) : buildWorkingDocFilename(safeBase, normalizedFormat);
    const finalPath = outputPath ? path.resolve(outputPath) : path.join(targetDir, outputFile);
    const writeRes = writeAtomic(finalPath, rendered.content);

    return {
      inputFile: safeBase,
      written: true,
      outputPath: finalPath,
      outputFile: path.basename(finalPath),
      relativeOutput: path.relative(config.rootDir, finalPath) || finalPath,
      format: normalizedFormat,
      onePerChannel: Boolean(onePerChannel),
      parsedLinks,
      testedUrls,
      workingStreams: rendered.streams,
      workingChannels: rendered.channels,
      groups: rendered.groups,
      deadOrRejected: Math.max(0, testedUrls - rendered.streams),
      bytes: writeRes.bytes,
      unchanged: writeRes.unchanged,
      durationMs: Date.now() - startedMs,
      generatedAt: new Date().toISOString(),
      message: `Generated ${path.basename(finalPath)} with ${rendered.streams} working stream(s) across ${rendered.channels} channel(s).`
    };
  } finally {
    if (progressTimer) clearInterval(progressTimer);
    try {
      db?.close();
    } catch {
      // Ignore close errors
    }
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
  }
}
