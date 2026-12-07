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
      SELECT s.id, s.channel_id, s.url, s.raw_name, s.raw_group,
             s.raw_tvg_id, s.raw_tvg_name, s.raw_logo,
             s.latency_ms, s.resolution, s.consecutive_failures,
             c.display_name, c.group_name, c.logo_url
      FROM sources s
      JOIN channels c ON c.id = s.channel_id
      WHERE s.is_active = 1
        AND s.stage = 'playable'
        AND s.source_type != 'iptv_playlist'
        AND (
          (s.origin_type = 'local_doc' AND s.present_in_doc = 1)
          OR (
            s.origin_type = 'remote_m3u'
            AND s.parent_source_id IN (
              SELECT id FROM sources WHERE origin_type = 'local_doc' AND present_in_doc = 1
            )
          )
        )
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
    const name = clean(row.display_name) || clean(row.raw_name) || 'Unnamed channel';
    const group = clean(row.group_name) || clean(row.raw_group) || 'General';
    const attributes = [];

    if (clean(row.raw_tvg_id)) attributes.push(`tvg-id="${clean(row.raw_tvg_id)}"`);
    attributes.push(`tvg-name="${clean(row.raw_tvg_name) || name}"`);

    const logo = clean(row.logo_url) || clean(row.raw_logo);
    if (logo) attributes.push(`tvg-logo="${logo}"`);
    attributes.push(`group-title="${group}"`);

    lines.push(`#EXTINF:-1 ${attributes.join(' ')},${name}`, row.url);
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
  const backupPath = path.join(backupDir, `${path.basename(filePath)}.${stamp}.bak`);
  fs.mkdirSync(backupDir, { recursive: true });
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
  fs.writeFileSync(temporaryPath, playlist.content, 'utf8');
  fs.renameSync(temporaryPath, targetPath);

  return { ...summary, backup };
}
