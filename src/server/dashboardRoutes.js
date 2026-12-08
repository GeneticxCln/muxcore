import express from 'express';
import { requireControlAuth, requireDashboardReadAuth } from '../security/controlAuth.js';

function formatHostForUrl(host) {
  const value = String(host || '127.0.0.1').trim();
  if (value.includes(':') && !value.startsWith('[')) {
    return `[${value}]`;
  }
  return value;
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[c]));
}

function renderDashboardHtml(config) {
  const addonName = escapeHtml(config.addonName);
  const urlHost = formatHostForUrl(config.host);
  const manifestHttp = escapeHtml(`http://${urlHost}:${config.port}/manifest.json`);
  const manifestStremio = escapeHtml(`stremio://${urlHost}:${config.port}/manifest.json`);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${addonName} — Status & Telemetry</title>
  <style>
    :root { color-scheme: dark; --bg: #0f1117; --card: #181c25; --border: #283041; --text: #e6ebf5; --muted: #8b95a8; --ok: #34d399; --warn: #fbbf24; --bad: #f87171; --accent: #60a5fa; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: var(--bg); color: var(--text); line-height: 1.45; }
    header { padding: 18px 24px; border-bottom: 1px solid var(--border); display: flex; flex-wrap: wrap; gap: 12px; align-items: center; justify-content: space-between; }
    h1 { margin: 0; font-size: 1.2rem; }
    .actions { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
    a.btn, button.btn { background: var(--accent); color: #0b1020; border: none; border-radius: 6px; padding: 8px 14px; font-weight: 600; text-decoration: none; cursor: pointer; font-size: 0.9rem; }
    button.btn.secondary { background: var(--card); color: var(--text); border: 1px solid var(--border); }
    button.btn:disabled { opacity: 0.5; cursor: not-allowed; }
    main { max-width: 1280px; margin: 0 auto; padding: 20px 24px; display: grid; gap: 20px; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; }
    .card { background: var(--card); border: 1px solid var(--border); border-radius: 8px; padding: 14px; }
    .kpi-label { font-size: 0.78rem; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; }
    .kpi-val { font-size: 1.6rem; font-weight: 700; margin-top: 4px; }
    .ok { color: var(--ok); } .warn { color: var(--warn); } .bad { color: var(--bad); }
    .banner { padding: 10px 14px; border-radius: 6px; background: #1c2436; border: 1px solid var(--border); font-size: 0.9rem; display: flex; justify-content: space-between; align-items: center; gap: 12px; }
    code { background: #10141e; padding: 2px 6px; border-radius: 4px; font-size: 0.85rem; }
    table { width: 100%; border-collapse: collapse; font-size: 0.85rem; }
    th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--border); vertical-align: top; }
    th { color: var(--muted); font-weight: 600; font-size: 0.78rem; text-transform: uppercase; }
    .table-wrap { overflow-x: auto; }
    .pill { display: inline-block; padding: 2px 7px; border-radius: 999px; font-size: 0.75rem; font-weight: 600; background: #242b3b; }
    .pill.playable, .pill.committed { background: rgba(52, 211, 153, 0.16); color: var(--ok); }
    .pill.valid_media, .pill.valid_playlist, .pill.degraded_preserved { background: rgba(251, 191, 36, 0.16); color: var(--warn); }
    .pill.dead, .pill.failed, .pill.interrupted { background: rgba(248, 113, 113, 0.16); color: var(--bad); }
    .filters { display: flex; gap: 10px; flex-wrap: wrap; margin-bottom: 12px; align-items: center; }
    input, select { background: var(--bg); color: var(--text); border: 1px solid var(--border); border-radius: 6px; padding: 6px 10px; font-size: 0.88rem; }
    .pager { display: flex; gap: 10px; align-items: center; justify-content: flex-end; margin-top: 10px; font-size: 0.85rem; color: var(--muted); }
    .url-cell { max-width: 340px; word-break: break-all; color: var(--muted); font-size: 0.8rem; }
  </style>
</head>
<body>
  <header>
    <div>
      <h1>${addonName}</h1>
      <div style="font-size:0.82rem;color:var(--muted);margin-top:2px;">
        Manifest: <code id="manifestUrl">${manifestHttp}</code>
      </div>
    </div>
    <div class="actions">
      <a class="btn" href="${manifestStremio}">Install in Stremio</a>
      <button class="btn secondary" id="copyBtn" type="button">Copy Manifest URL</button>
      <button class="btn secondary" id="refreshBtn" type="button">Re-scan doc/ Now</button>
    </div>
  </header>

  <main>
    <div class="banner" id="progressBanner">
      <span id="progressText">Loading status...</span>
      <span id="configSummary" style="color:var(--muted);font-size:0.8rem;"></span>
    </div>

    <section class="grid" id="kpiGrid"></section>

    <section class="card">
      <h2 style="margin:0 0 10px;font-size:1rem;">Recent Scans &amp; Telemetry</h2>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>ID</th><th>Trigger</th><th>Status</th><th>Tested</th>
              <th>Playable</th><th>Media</th><th>Playlist</th><th>Dead</th>
              <th>Deactivated</th><th>Links/s</th><th>EL p99 (ms)</th><th>Notes</th>
            </tr>
          </thead>
          <tbody id="scansBody"></tbody>
        </table>
      </div>
    </section>

    <section class="card">
      <h2 style="margin:0 0 10px;font-size:1rem;">Expansion Diagnostics (Latest Scan)</h2>
      <div id="expansionWarning" class="banner" style="display:none;margin-bottom:10px;border-color:#7c5b12;color:var(--warn);"></div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Budget</th><th>Unique Entries Seen</th><th>Extracted</th><th>Not Selected</th>
              <th>Capped Playlists</th><th>Truncated Playlists</th><th>Complete</th>
            </tr>
          </thead>
          <tbody id="expansionBody"></tbody>
        </table>
      </div>
      <div id="expansionSummary" style="margin-top:10px;color:var(--muted);font-size:0.85rem;"></div>
      <div class="table-wrap" style="margin-top:12px;">
        <table>
          <thead>
            <tr>
              <th>Playlist Host</th><th>Entries Seen</th><th>Parse Limit</th><th>Byte Truncated</th><th>Parse Capped</th>
            </tr>
          </thead>
          <tbody id="expansionPlaylistsBody"></tbody>
        </table>
      </div>
    </section>

    <section class="card">
      <h2 style="margin:0 0 10px;font-size:1rem;">Providers by Active Channels</h2>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Provider Host</th><th>Active Channels</th><th>Active Streams</th>
            </tr>
          </thead>
          <tbody id="providersBody"></tbody>
        </table>
      </div>
    </section>

    <section class="card">
      <h2 style="margin:0 0 10px;font-size:1rem;">Host Telemetry (Top 30)</h2>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Hostname</th><th>Requests</th><th>Success</th><th>Timeouts</th>
              <th>429 / 503</th><th>Resets</th><th>SSRF Blocked</th><th>Avg Latency</th>
            </tr>
          </thead>
          <tbody id="hostsBody"></tbody>
        </table>
      </div>
    </section>

    <section class="card">
      <h2 style="margin:0 0 10px;font-size:1rem;">Sources (Paginated)</h2>
      <div class="filters">
        <input id="searchInput" type="search" placeholder="Search name, group, or URL..." />
        <select id="stageSelect">
          <option value="">All stages</option>
          <option value="playable">playable</option>
          <option value="valid_media">valid_media</option>
          <option value="valid_playlist">valid_playlist</option>
          <option value="reachable">reachable</option>
          <option value="dead">dead</option>
        </select>
        <label style="font-size:0.85rem;color:var(--muted);">
          <input id="activeOnlyCheck" type="checkbox" /> Active only
        </label>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Raw Name</th><th>Type / Origin</th><th>Stage</th><th>Active</th>
              <th>In doc/</th><th>Quality / Latency</th><th>URL</th><th>Last Error</th>
            </tr>
          </thead>
          <tbody id="sourcesBody"></tbody>
        </table>
      </div>
      <div class="pager">
        <button class="btn secondary" id="prevPageBtn" type="button">Prev</button>
        <span id="pageInfo">Page 1</span>
        <button class="btn secondary" id="nextPageBtn" type="button">Next</button>
      </div>
    </section>
  </main>

  <script>
    let currentPage = 1;
    const pageSize = 25;
    let totalSources = 0;
    let adminToken = '';
    let refreshErrorUntil = 0;

    function esc(v) {
      return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }

    function authHeaders() {
      return adminToken ? { 'X-Admin-Token': adminToken } : {};
    }

    async function fetchApi(url, options = {}) {
      let res = await fetch(url, { ...options, headers: { ...authHeaders(), ...(options.headers || {}) } });
      if (res.status === 401) {
        const supplied = window.prompt('ADMIN_TOKEN is required. Enter it below:');
        if (supplied) {
          adminToken = supplied.trim();
          res = await fetch(url, { ...options, headers: { ...authHeaders(), ...(options.headers || {}) } });
        }
      }
      return res;
    }

    async function loadStatus() {
      const res = await fetchApi('/api/status');
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      const c = data.counts;
      const p = data.progress;

      const refreshBtn = document.getElementById('refreshBtn');
      refreshBtn.disabled = Boolean(p.running);

      if (Date.now() >= refreshErrorUntil) {
        document.getElementById('progressText').textContent = p.running
          ? 'Scanning (' + p.phase + '): HTTP ' + p.httpCompleted + '/' + p.totalQueued + ' • Stage 4 ' + p.playbackCompleted + '/' + p.playbackQueued + ' • Playable ' + p.playableFound
          : 'Idle — serving ' + (c.active_channels || 0) + ' active channels (' + (c.active_sources || 0) + ' streams) from SQLite';
      }

      document.getElementById('configSummary').textContent =
        'Mode: ' + data.config.groupingMode +
        ' • HTTP: ' + data.config.httpConcurrency + ' (' + data.config.httpPerHost + '/host)' +
        ' • Stage 4: ' + data.config.playbackConcurrency + ' (' + data.config.playbackPerHost + '/host)' +
        ' • Xtream API: ' + (data.config.xtreamJsonApi ? 'on' : 'off');

      const kpis = [
        ['Active Channels', c.active_channels || 0, 'ok'],
        ['Active Streams', c.active_sources || 0, 'ok'],
        ['Stage 4 Playable', c.playable_sources || 0, 'ok'],
        ['Stage 3 Valid Media', c.valid_media_sources || 0, 'warn'],
        ['Stage 2 Playlist', c.valid_playlist_sources || 0, 'warn'],
        ['Stage 1 Reachable', c.reachable_sources || 0, ''],
        ['Dead', c.dead_sources || 0, 'bad'],
        ['IPTV Playlists', c.iptv_playlists || 0, ''],
        ['Active Providers', (data.providerBreakdown || []).length, '']
      ];
      document.getElementById('kpiGrid').innerHTML = kpis.map(([label, val, cls]) =>
        '<div class="card"><div class="kpi-label">' + esc(label) + '</div><div class="kpi-val ' + cls + '">' + esc(val) + '</div></div>'
      ).join('');

      document.getElementById('scansBody').innerHTML = (data.recentScans || []).map((s) =>
        '<tr>' +
          '<td>' + esc(s.id) + '</td>' +
          '<td>' + esc(s.trigger) + '</td>' +
          '<td><span class="pill ' + esc(s.status) + '">' + esc(s.status) + '</span></td>' +
          '<td>' + esc(s.tested_urls) + '</td>' +
          '<td>' + esc(s.playable_count) + '</td>' +
          '<td>' + esc(s.media_count) + '</td>' +
          '<td>' + esc(s.playlist_count) + '</td>' +
          '<td>' + esc(s.dead_count) + '</td>' +
          '<td>' + esc(s.deactivated_count) + '</td>' +
          '<td>' + esc(s.links_per_sec ?? '-') + '</td>' +
          '<td>' + esc(s.el_delay_p99_ms ?? '-') + '</td>' +
          '<td style="max-width:260px;color:var(--muted);">' + esc(s.notes || '') + '</td>' +
        '</tr>'
      ).join('') || '<tr><td colspan="12" style="color:var(--muted);">No scans yet</td></tr>';

      const latestScan = (data.recentScans || [])[0];
      let expansion = null;
      try {
        expansion = latestScan?.expansion_diagnostics ? JSON.parse(latestScan.expansion_diagnostics) : null;
      } catch {
        expansion = null;
      }
      document.getElementById('expansionBody').innerHTML = expansion
        ? '<tr>' + [
            expansion.budget,
            expansion.uniqueEntriesDiscovered,
            expansion.entriesExtracted,
            expansion.notSelected,
            expansion.cappedPlaylists,
            expansion.truncatedPlaylists,
            expansion.complete == null ? '-' : expansion.complete ? 'yes' : 'no'
          ].map((value) => '<td>' + esc(value ?? '-') + '</td>').join('') + '</tr>'
        : '<tr><td colspan="7" style="color:var(--muted);">No expansion diagnostics for the latest scan</td></tr>';
      document.getElementById('expansionSummary').textContent = expansion
        ? 'Per-playlist parse limit: ' + (expansion.perPlaylistParseLimit ?? '-') +
          ' • Playlists discovered: ' + (expansion.playlistsDiscovered ?? '-') +
          ' • Limited playlists: ' + (expansion.limitedPlaylistCount ?? 0) +
          ' • Budget exhausted: ' + (expansion.budgetExhausted ? 'yes' : 'no') +
          ' • Time limit reached: ' + (expansion.timeLimitReached ? 'yes' : 'no')
        : '';

      const expansionWarning = document.getElementById('expansionWarning');
      const overBudget = expansion && expansion.budget > 0 && expansion.uniqueEntriesDiscovered > expansion.budget * 2;
      expansionWarning.style.display = overBudget ? '' : 'none';
      expansionWarning.textContent = overBudget
        ? 'Expansion is bounded: ' + expansion.uniqueEntriesDiscovered + ' unique entries seen for a budget of ' + expansion.budget +
          ' (' + expansion.notSelected + ' not selected). Raise REMOTE_M3U_MAX_CHANNELS or expect partial expansion.'
        : '';

      const limitedPlaylists = expansion?.limitedPlaylists || [];
      document.getElementById('expansionPlaylistsBody').innerHTML = limitedPlaylists.length
        ? limitedPlaylists.map((playlist) =>
            '<tr>' +
              '<td>' + esc(playlist.host) + '</td>' +
              '<td>' + esc(playlist.entriesSeen) + '</td>' +
              '<td>' + esc(playlist.parseLimit) + '</td>' +
              '<td>' + (playlist.truncated ? 'yes' : 'no') + '</td>' +
              '<td>' + (playlist.parseCapped ? 'yes' : 'no') + '</td>' +
            '</tr>'
          ).join('')
        : '<tr><td colspan="5" style="color:var(--muted);">No playlists hit the parse or byte cap</td></tr>';

      document.getElementById('providersBody').innerHTML = (data.providerBreakdown || []).map((p) =>
        '<tr>' +
          '<td>' + esc(p.hostname) + '</td>' +
          '<td>' + esc(p.activeChannels) + '</td>' +
          '<td>' + esc(p.activeStreams) + '</td>' +
        '</tr>'
      ).join('') || '<tr><td colspan="3" style="color:var(--muted);">No active providers</td></tr>';

      document.getElementById('hostsBody').innerHTML = (data.hostStats || []).map((h) =>
        '<tr>' +
          '<td>' + esc(h.hostname) + '</td>' +
          '<td>' + esc(h.total_requests) + '</td>' +
          '<td>' + esc(h.success_count) + '</td>' +
          '<td>' + esc(h.timeouts) + '</td>' +
          '<td>' + esc(h.rate_limited_429) + '</td>' +
          '<td>' + esc(h.conn_resets) + '</td>' +
          '<td>' + esc(h.ssrf_blocked) + '</td>' +
          '<td>' + (h.avg_latency_ms != null ? esc(h.avg_latency_ms) + 'ms' : '-') + '</td>' +
        '</tr>'
      ).join('') || '<tr><td colspan="8" style="color:var(--muted);">No host telemetry yet</td></tr>';

      return p.running;
    }

    async function loadSources() {
      const params = new URLSearchParams({
        page: String(currentPage),
        pageSize: String(pageSize)
      });
      const stage = document.getElementById('stageSelect').value;
      const search = document.getElementById('searchInput').value.trim();
      const activeOnly = document.getElementById('activeOnlyCheck').checked;
      if (stage) params.set('stage', stage);
      if (search) params.set('search', search);
      if (activeOnly) params.set('activeOnly', '1');

      const res = await fetchApi('/api/sources?' + params.toString());
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      totalSources = data.total;
      const totalPages = Math.max(1, Math.ceil(totalSources / pageSize));
      if (currentPage > totalPages) {
        currentPage = totalPages;
        return loadSources();
      }
      document.getElementById('pageInfo').textContent = 'Page ' + currentPage + ' of ' + totalPages + ' (' + totalSources + ' total)';
      document.getElementById('prevPageBtn').disabled = currentPage <= 1;
      document.getElementById('nextPageBtn').disabled = currentPage >= totalPages;

      document.getElementById('sourcesBody').innerHTML = (data.items || []).map((s) =>
        '<tr>' +
          '<td><strong>' + esc(s.raw_name) + '</strong><div style="font-size:0.76rem;color:var(--muted);">' + esc(s.raw_group || 'General') + '</div></td>' +
          '<td>' + esc(s.source_type) + '<div style="font-size:0.75rem;color:var(--muted);">' + esc(s.origin_type) + '</div></td>' +
          '<td><span class="pill ' + esc(s.stage) + '">' + esc(s.stage) + '</span></td>' +
          '<td>' + (s.is_active ? '<span class="ok">Yes</span>' : 'No') + '</td>' +
          '<td>' + (s.present_in_doc ? 'Yes' : '<span class="warn">Missing</span>') + '</td>' +
          '<td>' + esc([s.resolution, s.video_codec, s.latency_ms != null ? s.latency_ms + 'ms' : null].filter(Boolean).join(' • ') || '-') + '</td>' +
          '<td class="url-cell">' + esc(s.url) + '</td>' +
          '<td style="max-width:220px;color:var(--bad);font-size:0.78rem;">' + esc(s.last_error || '') + '</td>' +
        '</tr>'
      ).join('') || '<tr><td colspan="8" style="color:var(--muted);">No matching sources</td></tr>';
    }

    document.getElementById('copyBtn').addEventListener('click', async () => {
      await navigator.clipboard?.writeText(document.getElementById('manifestUrl').textContent);
    });

    document.getElementById('refreshBtn').addEventListener('click', async () => {
      const btn = document.getElementById('refreshBtn');
      btn.disabled = true;
      let failed = false;
      try {
        const res = await fetchApi('/api/refresh', { method: 'POST' });
        if (!res.ok) {
          failed = true;
          const body = await res.json().catch(() => ({}));
          refreshErrorUntil = Date.now() + 8000;
          document.getElementById('progressText').textContent =
            'Refresh failed (' + res.status + '): ' + (body.error || 'unknown error');
        } else {
          refreshErrorUntil = 0;
        }
      } catch (err) {
        failed = true;
        refreshErrorUntil = Date.now() + 8000;
        document.getElementById('progressText').textContent = 'Refresh failed: ' + err.message;
      }
      if (failed) {
        btn.disabled = false;
        return;
      }
      try {
        await loadStatus();
      } catch {
        btn.disabled = false;
      }
    });

    for (const id of ['stageSelect', 'activeOnlyCheck']) {
      document.getElementById(id).addEventListener('change', () => { currentPage = 1; loadSources(); });
    }
    let searchTimer;
    document.getElementById('searchInput').addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => { currentPage = 1; loadSources(); }, 250);
    });
    document.getElementById('prevPageBtn').addEventListener('click', () => { if (currentPage > 1) { currentPage--; loadSources(); } });
    document.getElementById('nextPageBtn').addEventListener('click', () => { currentPage++; loadSources(); });

    async function tick() {
      try {
        const running = await loadStatus();
        await loadSources();
        setTimeout(tick, running ? 2000 : 10000);
      } catch {
        // Keep polling through transient failures instead of silently stopping updates.
        document.getElementById('progressText').textContent = 'Dashboard connection lost — retrying...';
        setTimeout(tick, 5000);
      }
    }
    tick();
  </script>
</body>
</html>`;
}

/**
 * Localhost telemetry dashboard and protected control routes.
 * Intentionally does NOT emit wildcard Access-Control-Allow-Origin headers.
 */
export function createDashboardRouter({ repo, scanner, config }) {
  const router = express.Router();
  const controlGuard = requireControlAuth(config);
  const apiReadGuard = requireDashboardReadAuth(config);
  const htmlGuard = requireDashboardReadAuth(config, { allowHtmlShellWhenTokenSet: true });

  router.get('/', htmlGuard, (req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.send(renderDashboardHtml(config));
  });

  router.get('/api/status', apiReadGuard, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      counts: repo.getSummaryCounts(),
      progress: scanner ? scanner.getLiveProgress() : { running: false, phase: 'idle' },
      recentScans: repo.getRecentScans(15),
      providerBreakdown: repo.getProviderBreakdown(),
      hostStats: repo.getHostStats(30),
      config: {
        groupingMode: config.groupingMode,
        minServeStage: config.minServeStage,
        httpConcurrency: config.httpConcurrency,
        httpPerHost: config.httpPerHost,
        playbackConcurrency: config.playbackConcurrency,
        playbackPerHost: config.playbackPerHost,
        expandRemoteM3u: config.expandRemoteM3u,
        xtreamJsonApi: config.xtreamJsonApi,
        removedFromDocPolicy: config.removedFromDocPolicy
      }
    });
  });

  router.get('/api/sources', apiReadGuard, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const stage = typeof req.query.stage === 'string' && req.query.stage ? req.query.stage : null;
    const activeOnly = req.query.activeOnly === '1' || req.query.activeOnly === 'true';
    const search = typeof req.query.search === 'string' && req.query.search ? req.query.search : null;
    const page = Number.parseInt(req.query.page, 10) || 1;
    const pageSize = Number.parseInt(req.query.pageSize, 10) || 50;

    res.json(repo.querySourcesPaginated({ stage, activeOnly, search, page, pageSize }));
  });

  router.post('/api/refresh', controlGuard, (req, res) => {
    if (!scanner) {
      res.status(503).json({ error: 'Scanner not initialized' });
      return;
    }
    if (scanner.getLiveProgress().running) {
      res.status(409).json({ status: 'already_running', progress: scanner.getLiveProgress() });
      return;
    }

    const includeRecentlyDead = Boolean(req.body?.includeRecentlyDead);
    // Fire scan asynchronously so HTTP handler returns immediately
    scanner.runScan({ trigger: 'manual', includeRecentlyDead }).catch((err) => {
      console.error('[scanner] Manual scan failed:', err);
    });

    res.status(202).json({ status: 'started' });
  });

  return router;
}
