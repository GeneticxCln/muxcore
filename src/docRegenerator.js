import fs from 'node:fs';
import path from 'node:path';

function clean(value) {
  return String(value ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/"/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function isPortalLikeUrl(url) {
  return /\/get\.php/i.test(url) || /\/player_api\.php/i.test(url);
}

export function resolveLatestCommittedScan(db) {
  const newestScan = db
    .prepare('SELECT id, status FROM scans ORDER BY id DESC LIMIT 1')
    .get();
  if (!newestScan) {
    throw new Error('No scans found; run a scan before regenerating the doc');
  }
  if (newestScan.status === 'running' || newestScan.status === 'evaluating') {
    throw new Error(`Scan #${newestScan.id} is ${newestScan.status}; wait for it to finish first`);
  }

  const latestScan = db
    .prepare(`
      SELECT id, status, finished_at, doc_snapshot_complete
      FROM scans
      WHERE status = 'committed'
      ORDER BY id DESC
      LIMIT 1
    `)
    .get();
  if (!latestScan) {
    throw new Error('No committed scan found; run a successful scan before regenerating the doc');
  }
  if (!latestScan.doc_snapshot_complete) {
    throw new Error(`Scan #${latestScan.id} did not complete a full doc snapshot; refusing to export`);
  }

  return {
    latestScan,
    skippedNewerScan: newestScan.id === latestScan.id ? null : { id: newestScan.id, status: newestScan.status }
  };
}

export function selectSources(db) {
  return db
    .prepare(`
      WITH RECURSIVE doc_tree(id) AS (
        SELECT id FROM sources WHERE origin_type = 'local_doc' AND present_in_doc = 1
        UNION ALL
        SELECT s.id
        FROM sources s
        JOIN doc_tree dt ON s.parent_source_id = dt.id
        WHERE s.origin_type = 'remote_m3u' AND s.present_in_doc = 1
      )
      SELECT s.id, s.channel_id, s.url, s.raw_name, s.raw_group,
             s.raw_tvg_id, s.raw_tvg_name, s.raw_logo, s.headers_json,
             s.latency_ms, s.resolution, s.consecutive_failures,
             c.display_name, c.group_name, c.logo_url
      FROM sources s
      JOIN channels c ON c.id = s.channel_id
      WHERE s.is_active = 1
        AND s.stage = 'playable'
        AND s.source_type != 'iptv_playlist'
        AND s.id IN (SELECT id FROM doc_tree)
      ORDER BY c.group_name COLLATE NOCASE ASC,
               c.display_name COLLATE NOCASE ASC,
               s.id ASC
    `)
    .all();
}

function parseResolutionHeight(resolution) {
  const match = String(resolution || '').match(/(\d{3,4})p/i) || String(resolution || '').match(/x(\d{3,4})/i);
  return match ? Number.parseInt(match[1], 10) : 0;
}

export function pickBestPerChannel(rows) {
  const bestByChannel = new Map();

  for (const row of rows) {
    const current = bestByChannel.get(row.channel_id);
    if (!current) {
      bestByChannel.set(row.channel_id, row);
      continue;
    }

    const resolutionDiff = parseResolutionHeight(row.resolution) - parseResolutionHeight(current.resolution);
    if (resolutionDiff !== 0) {
      if (resolutionDiff > 0) bestByChannel.set(row.channel_id, row);
      continue;
    }

    const latencyA = row.latency_ms ?? Number.MAX_SAFE_INTEGER;
    const latencyB = current.latency_ms ?? Number.MAX_SAFE_INTEGER;
    if (latencyA !== latencyB) {
      if (latencyA < latencyB) bestByChannel.set(row.channel_id, row);
      continue;
    }

    const failuresA = row.consecutive_failures ?? Number.MAX_SAFE_INTEGER;
    const failuresB = current.consecutive_failures ?? Number.MAX_SAFE_INTEGER;
    if (failuresA !== failuresB) {
      if (failuresA < failuresB) bestByChannel.set(row.channel_id, row);
      continue;
    }

    if (row.id < current.id) bestByChannel.set(row.channel_id, row);
  }

  return [...bestByChannel.values()].sort((a, b) =>
    a.group_name.localeCompare(b.group_name) || a.display_name.localeCompare(b.display_name) || a.id - b.id
  );
}

function parseHeadersJson(headersJson) {
  if (!headersJson) return null;
  try {
    const parsed = JSON.parse(headersJson);
    if (!parsed || typeof parsed !== 'object') return null;
    const cleanHeaders = {};
    for (const [k, v] of Object.entries(parsed)) {
      const key = String(k || '').replace(/[\r\n]+/g, '').trim();
      const val = String(v ?? '').replace(/[\r\n]+/g, '').trim();
      if (key && val) cleanHeaders[key] = val;
    }
    return Object.keys(cleanHeaders).length > 0 ? cleanHeaders : null;
  } catch {
    return null;
  }
}

export function renderPlaylist(rows) {
  const byUrl = new Map();
  for (const row of rows) {
    if (!byUrl.has(row.url)) byUrl.set(row.url, row);
  }

  const entries = [...byUrl.values()];
  const bad = entries.filter((row) => !/^https?:\/\//i.test(row.url) || /[\s"]/.test(row.url));
  if (bad.length > 0) {
    throw new Error(`${bad.length} playable URLs contain whitespace/quotes or are not http(s); refusing to write`);
  }

  const lines = ['#EXTM3U'];
  const channels = new Set();
  const groups = new Set();

  for (const row of entries) {
    // Preserve per-mirror raw_name so grouped backup streams retain their labels across scans.
    const name = clean(row.raw_name) || clean(row.display_name) || 'Unnamed channel';
    const group = clean(row.group_name) || clean(row.raw_group) || 'General';
    const attributes = [];

    if (clean(row.raw_tvg_id)) attributes.push(`tvg-id="${clean(row.raw_tvg_id)}"`);
    attributes.push(`tvg-name="${clean(row.raw_tvg_name) || name}"`);

    const logo = clean(row.logo_url) || clean(row.raw_logo);
    if (logo) attributes.push(`tvg-logo="${logo}"`);
    attributes.push(`group-title="${group}"`);

    lines.push(`#EXTINF:-1 ${attributes.join(' ')},${name}`);

    const headers = parseHeadersJson(row.headers_json);
    if (headers) {
      const extraHeaders = {};
      for (const [k, v] of Object.entries(headers)) {
        const lower = k.toLowerCase();
        if (lower === 'user-agent') {
          lines.push(`#EXTVLCOPT:http-user-agent=${v}`);
        } else if (lower === 'referer' || lower === 'referrer') {
          lines.push(`#EXTVLCOPT:http-referrer=${v}`);
        } else {
          extraHeaders[k] = v;
        }
      }
      if (Object.keys(extraHeaders).length > 0) {
        lines.push(`#EXTHTTP:${JSON.stringify(extraHeaders)}`);
      }
    }

    lines.push(row.url);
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

function backupFile(filePath, dataDir) {
  const backupDir = path.join(dataDir, 'backups');
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '');
  const base = path.basename(filePath);
  fs.mkdirSync(backupDir, { recursive: true });
  let backupPath = path.join(backupDir, `${base}.${stamp}.bak`);
  let seq = 1;
  while (fs.existsSync(backupPath)) {
    backupPath = path.join(backupDir, `${base}.${stamp}-${seq}.bak`);
    seq += 1;
  }
  fs.copyFileSync(filePath, backupPath);
  return backupPath;
}

/**
 * Rebuilds doc/tv.txt from the latest committed scan's active, playable
 * individual streams. Returns a summary; never includes stream URLs.
 */
export function regenerateDoc({ db, config, outputPath = null, onePerChannel = false, dryRun = false } = {}) {
  const { latestScan, skippedNewerScan } = resolveLatestCommittedScan(db);
  const rows = selectSources(db);
  const portalLike = rows.filter((row) => isPortalLikeUrl(row.url));
  const usableRows = rows.filter((row) => !isPortalLikeUrl(row.url));
  if (usableRows.length === 0) {
    throw new Error('No active playable individual streams found; refusing to overwrite the doc');
  }

  const selectedRows = onePerChannel ? pickBestPerChannel(usableRows) : usableRows;
  const playlist = renderPlaylist(selectedRows);
  const targetPath = outputPath || path.join(config.docDir, 'tv.txt');
  const summary = {
    scan: latestScan.id,
    scanStatus: latestScan.status,
    skippedNewerScan,
    mode: onePerChannel ? 'one-per-channel' : 'all-playable',
    streamUrls: playlist.streams,
    channels: playlist.channels,
    groups: playlist.groups,
    excludedPortalUrls: portalLike.length,
    output: path.relative(config.rootDir, targetPath) || targetPath,
    bytes: Buffer.byteLength(playlist.content)
  };

  if (dryRun) {
    return { ...summary, dryRun: true };
  }

  const existing = fs.existsSync(targetPath) ? fs.readFileSync(targetPath, 'utf8') : null;
  if (existing === playlist.content) {
    return { ...summary, unchanged: true };
  }

  const backup = existing === null ? null : backupFile(targetPath, config.dataDir);
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const temporaryPath = `${targetPath}.tmp-${process.pid}`;
  try {
    fs.writeFileSync(temporaryPath, playlist.content, 'utf8');
    fs.renameSync(temporaryPath, targetPath);
  } catch (err) {
    try {
      if (fs.existsSync(temporaryPath)) fs.unlinkSync(temporaryPath);
    } catch {
      // Ignore cleanup failure
    }
    throw err;
  }

  return { ...summary, backup };
}
