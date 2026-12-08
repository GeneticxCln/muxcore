function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[c]));
}

function formatHostForUrl(host) {
  const value = String(host || '127.0.0.1').trim();
  if (value.includes(':') && !value.startsWith('[')) {
    return `[${value}]`;
  }
  return value;
}

export function renderDashboardHtml(config) {
  const addonName = escapeHtml(config.addonName);
  const urlHost = formatHostForUrl(config.host);
  const manifestHttp = escapeHtml(`http://${urlHost}:${config.port}/manifest.json`);
  const manifestStremio = escapeHtml(`stremio://${urlHost}:${config.port}/manifest.json`);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${addonName} — Smart Command Center</title>
  <style>
    :root {
      color-scheme: dark;
      --bg: #0b0e14;
      --bg-elev: #121722;
      --card: #161c29;
      --card-hover: #1b2333;
      --border: #253046;
      --border-soft: #1d2638;
      --text: #e8eef8;
      --muted: #8d9ab0;
      --ok: #34d399;
      --ok-bg: rgba(52, 211, 153, 0.14);
      --warn: #fbbf24;
      --warn-bg: rgba(251, 191, 36, 0.14);
      --bad: #f87171;
      --bad-bg: rgba(248, 113, 113, 0.14);
      --accent: #60a5fa;
      --accent-bg: rgba(96, 165, 250, 0.14);
      --purple: #a78bfa;
      --purple-bg: rgba(167, 139, 250, 0.14);
      --radius: 10px;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: Inter, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      background: radial-gradient(circle at top right, rgba(96,165,250,0.08), transparent 45%), var(--bg);
      color: var(--text);
      line-height: 1.45;
      min-height: 100vh;
    }
    a { color: var(--accent); }
    header {
      position: sticky; top: 0; z-index: 40;
      background: rgba(11, 14, 20, 0.92);
      backdrop-filter: blur(10px);
      border-bottom: 1px solid var(--border);
      padding: 12px 22px;
      display: flex; flex-wrap: wrap; gap: 12px; align-items: center; justify-content: space-between;
    }
    .brand { display: flex; align-items: center; gap: 12px; }
    .brand-icon {
      width: 36px; height: 36px; border-radius: 9px;
      background: linear-gradient(135deg, #3b82f6, #8b5cf6);
      display: grid; place-items: center; font-weight: 800; font-size: 0.95rem; color: #fff;
      box-shadow: 0 4px 14px rgba(59, 130, 246, 0.35);
    }
    .brand h1 { margin: 0; font-size: 1.08rem; letter-spacing: -0.01em; }
    .brand-sub { font-size: 0.78rem; color: var(--muted); display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-top: 2px; }
    .health-strip { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
    .chip {
      display: inline-flex; align-items: center; gap: 5px;
      padding: 3px 9px; border-radius: 999px; font-size: 0.74rem; font-weight: 600;
      background: var(--card); border: 1px solid var(--border); color: var(--muted);
    }
    .chip .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--muted); }
    .chip.ok { color: var(--ok); border-color: rgba(52,211,153,0.3); background: var(--ok-bg); }
    .chip.ok .dot { background: var(--ok); }
    .chip.warn { color: var(--warn); border-color: rgba(251,191,36,0.3); background: var(--warn-bg); }
    .chip.warn .dot { background: var(--warn); }
    .chip.bad { color: var(--bad); border-color: rgba(248,113,113,0.3); background: var(--bad-bg); }
    .chip.bad .dot { background: var(--bad); }
    .actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
    .btn {
      display: inline-flex; align-items: center; gap: 6px;
      background: var(--accent); color: #09111f; border: 1px solid transparent;
      border-radius: 7px; padding: 7px 12px; font-weight: 600; text-decoration: none;
      cursor: pointer; font-size: 0.84rem; transition: 0.15s ease;
    }
    .btn:hover:not(:disabled) { filter: brightness(1.08); }
    .btn.secondary { background: var(--card); color: var(--text); border-color: var(--border); }
    .btn.secondary:hover:not(:disabled) { background: var(--card-hover); border-color: #3a4a6b; }
    .btn.danger { background: var(--bad-bg); color: var(--bad); border-color: rgba(248,113,113,0.35); }
    .btn.ok { background: var(--ok-bg); color: var(--ok); border-color: rgba(52,211,153,0.35); }
    .btn.sm { padding: 4px 8px; font-size: 0.76rem; border-radius: 6px; }
    .btn:disabled { opacity: 0.45; cursor: not-allowed; }

    .nav-bar {
      background: var(--bg-elev);
      border-bottom: 1px solid var(--border);
      padding: 0 22px;
      display: flex; gap: 4px; overflow-x: auto;
    }
    .tab-btn {
      background: none; border: none; border-bottom: 2px solid transparent;
      color: var(--muted); padding: 11px 14px; font-size: 0.86rem; font-weight: 600;
      cursor: pointer; display: inline-flex; align-items: center; gap: 7px; white-space: nowrap;
      transition: 0.15s ease;
    }
    .tab-btn:hover { color: var(--text); }
    .tab-btn.active { color: var(--accent); border-bottom-color: var(--accent); }
    .tab-badge {
      background: var(--card); border: 1px solid var(--border); color: var(--muted);
      border-radius: 999px; padding: 1px 7px; font-size: 0.71rem; font-weight: 700;
    }
    .tab-btn.active .tab-badge { background: var(--accent-bg); color: var(--accent); border-color: rgba(96,165,250,0.35); }

    main { max-width: 1380px; margin: 0 auto; padding: 18px 22px 48px; display: grid; gap: 18px; }
    .tab-panel { display: none; gap: 18px; }
    .tab-panel.active { display: grid; }

    .scan-bar {
      background: var(--card); border: 1px solid var(--border); border-radius: var(--radius);
      padding: 12px 16px; display: grid; gap: 8px;
    }
    .scan-bar-top { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; font-size: 0.88rem; }
    .progress-track { height: 7px; background: #0e131e; border-radius: 999px; overflow: hidden; border: 1px solid var(--border-soft); }
    .progress-fill { height: 100%; width: 0%; background: linear-gradient(90deg, #3b82f6, #34d399); transition: width 0.35s ease; }

    .grid-kpi { display: grid; grid-template-columns: repeat(auto-fit, minmax(155px, 1fr)); gap: 12px; }
    .grid-2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(380px, 1fr)); gap: 16px; }
    .grid-3 { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 16px; }
    .card {
      background: var(--card); border: 1px solid var(--border); border-radius: var(--radius); padding: 16px;
    }
    .card-head { display: flex; justify-content: space-between; align-items: center; gap: 10px; margin-bottom: 12px; flex-wrap: wrap; }
    .card h2 { margin: 0; font-size: 0.98rem; font-weight: 700; }
    .card-sub { font-size: 0.8rem; color: var(--muted); }

    .kpi-card { background: var(--card); border: 1px solid var(--border); border-radius: var(--radius); padding: 14px; }
    .kpi-label { font-size: 0.72rem; color: var(--muted); text-transform: uppercase; letter-spacing: 0.05em; font-weight: 600; }
    .kpi-val { font-size: 1.55rem; font-weight: 800; margin-top: 4px; letter-spacing: -0.02em; }
    .kpi-meta { font-size: 0.75rem; color: var(--muted); margin-top: 2px; }
    .ok { color: var(--ok); } .warn { color: var(--warn); } .bad { color: var(--bad); } .accent { color: var(--accent); } .purple { color: var(--purple); }

    .insight-list { display: grid; gap: 10px; }
    .insight {
      display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap;
      padding: 11px 14px; border-radius: 8px; border: 1px solid var(--border); background: var(--bg-elev);
    }
    .insight.warn { border-color: rgba(251,191,36,0.35); background: rgba(251,191,36,0.06); }
    .insight.critical { border-color: rgba(248,113,113,0.4); background: rgba(248,113,113,0.08); }
    .insight.ok { border-color: rgba(52,211,153,0.3); background: rgba(52,211,153,0.06); }
    .insight-title { font-weight: 700; font-size: 0.88rem; }
    .insight-detail { font-size: 0.8rem; color: var(--muted); margin-top: 2px; }

    .bar-list { display: grid; gap: 9px; }
    .bar-row { display: grid; gap: 4px; }
    .bar-row.clickable { cursor: pointer; padding: 4px 6px; margin: -4px -6px; border-radius: 6px; }
    .bar-row.clickable:hover { background: var(--card-hover); }
    .bar-meta { display: flex; justify-content: space-between; font-size: 0.8rem; gap: 8px; }
    .bar-track { height: 8px; background: #0e131e; border-radius: 999px; overflow: hidden; }
    .bar-fill { height: 100%; border-radius: 999px; background: var(--accent); transition: width 0.35s ease; }
    .bar-fill.ok { background: var(--ok); }
    .bar-fill.warn { background: var(--warn); }
    .bar-fill.bad { background: var(--bad); }
    .bar-fill.purple { background: var(--purple); }

    code { background: #0d111a; padding: 2px 6px; border-radius: 5px; font-size: 0.82rem; border: 1px solid var(--border-soft); }
    table { width: 100%; border-collapse: collapse; font-size: 0.83rem; }
    th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--border-soft); vertical-align: top; }
    th { color: var(--muted); font-weight: 600; font-size: 0.74rem; text-transform: uppercase; letter-spacing: 0.04em; }
    tr:hover td { background: rgba(255,255,255,0.015); }
    .table-wrap { overflow-x: auto; }
    .pill { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 0.72rem; font-weight: 700; background: #222a3a; color: var(--text); }
    .pill.playable, .pill.committed { background: var(--ok-bg); color: var(--ok); }
    .pill.valid_media, .pill.valid_playlist, .pill.degraded_preserved { background: var(--warn-bg); color: var(--warn); }
    .pill.dead, .pill.failed, .pill.interrupted { background: var(--bad-bg); color: var(--bad); }
    .pill.hls, .pill.movie { background: var(--accent-bg); color: var(--accent); }
    .pill.series { background: var(--purple-bg); color: var(--purple); }

    .filters { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 12px; align-items: center; }
    input, select {
      background: var(--bg); color: var(--text); border: 1px solid var(--border);
      border-radius: 7px; padding: 7px 10px; font-size: 0.85rem;
    }
    input[type="search"] { min-width: 220px; flex: 1; max-width: 380px; }
    .pager { display: flex; gap: 10px; align-items: center; justify-content: space-between; margin-top: 12px; font-size: 0.82rem; color: var(--muted); flex-wrap: wrap; }
    .url-cell { max-width: 310px; word-break: break-all; color: var(--muted); font-size: 0.77rem; font-family: ui-monospace, SFMono-Regular, monospace; }

    .channel-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(310px, 1fr)); gap: 12px; }
    .channel-card {
      background: var(--bg-elev); border: 1px solid var(--border); border-radius: 9px; padding: 12px;
      display: grid; gap: 8px;
    }
    .channel-top { display: flex; gap: 10px; align-items: center; }
    .channel-logo {
      width: 44px; height: 44px; border-radius: 8px; object-fit: contain; background: #0c1018;
      border: 1px solid var(--border-soft); flex-shrink: 0;
    }
    .channel-logo-ph {
      width: 44px; height: 44px; border-radius: 8px; background: #1d2536;
      display: grid; place-items: center; font-weight: 700; font-size: 0.85rem; color: var(--muted); flex-shrink: 0;
    }
    .mirror-list { display: grid; gap: 6px; border-top: 1px solid var(--border-soft); padding-top: 8px; }
    .mirror-row {
      display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap;
      font-size: 0.77rem; padding: 5px 7px; border-radius: 6px; background: rgba(255,255,255,0.02);
    }

    .vod-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 12px; }
    .vod-card {
      background: var(--bg-elev); border: 1px solid var(--border); border-radius: 9px; overflow: hidden;
      display: flex; flex-direction: column; transition: transform 0.15s ease, border-color 0.15s ease;
    }
    .vod-card.clickable { cursor: pointer; }
    .vod-card.clickable:hover { transform: translateY(-2px); border-color: var(--accent); }
    .vod-poster { width: 100%; aspect-ratio: 2 / 3; object-fit: cover; background: #0c1018; display: block; }
    .vod-poster-ph {
      width: 100%; aspect-ratio: 2 / 3; background: linear-gradient(160deg, #1b2436, #101521);
      display: grid; place-items: center; color: var(--muted); font-size: 0.8rem; padding: 10px; text-align: center;
    }
    .vod-body { padding: 9px; display: grid; gap: 4px; }
    .vod-title { font-weight: 700; font-size: 0.83rem; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
    .vod-sub { font-size: 0.74rem; color: var(--muted); display: flex; justify-content: space-between; gap: 6px; }

    .subtabs { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 12px; }
    .subtab {
      background: var(--bg); color: var(--muted); border: 1px solid var(--border);
      border-radius: 7px; padding: 6px 11px; font-size: 0.82rem; font-weight: 600; cursor: pointer;
    }
    .subtab.active { background: var(--accent-bg); color: var(--accent); border-color: rgba(96,165,250,0.45); }

    .banner {
      padding: 10px 14px; border-radius: 8px; background: #1c2436; border: 1px solid var(--border);
      font-size: 0.85rem; display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap;
    }
    .toast-stack {
      position: fixed; right: 18px; bottom: 18px; z-index: 90; display: grid; gap: 8px; max-width: 380px;
    }
    .toast {
      background: #182032; border: 1px solid var(--border); border-left: 4px solid var(--accent);
      border-radius: 8px; padding: 10px 14px; font-size: 0.84rem; box-shadow: 0 10px 28px rgba(0,0,0,0.45);
    }
    .toast.ok { border-left-color: var(--ok); }
    .toast.warn { border-left-color: var(--warn); }
    .toast.bad { border-left-color: var(--bad); }

    .modal-backdrop {
      position: fixed; inset: 0; background: rgba(5,8,14,0.75); z-index: 80;
      display: none; place-items: center; padding: 20px;
    }
    .modal-backdrop.open { display: grid; }
    .modal {
      background: var(--card); border: 1px solid var(--border); border-radius: 12px;
      max-width: 780px; width: 100%; max-height: 85vh; display: flex; flex-direction: column; overflow: hidden;
    }
    .modal-head {
      padding: 14px 18px; border-bottom: 1px solid var(--border);
      display: flex; justify-content: space-between; align-items: center; gap: 12px;
    }
    .modal-body { padding: 16px 18px; overflow-y: auto; display: grid; gap: 12px; }
    .log-box {
      background: #0c1018; border: 1px solid var(--border-soft); border-radius: 8px;
      padding: 10px 12px; max-height: 280px; overflow-y: auto; font-family: ui-monospace, SFMono-Regular, monospace;
      font-size: 0.78rem; display: grid; gap: 5px;
    }
    .muted { color: var(--muted); }
  </style>
</head>
<body>
  <header>
    <div class="brand">
      <div class="brand-icon">TV</div>
      <div>
        <h1>${addonName}</h1>
        <div class="brand-sub">
          <span>Manifest: <code id="manifestUrl">${manifestHttp}</code></span>
          <span id="configSummary"></span>
        </div>
      </div>
    </div>
    <div class="health-strip" id="healthStrip"></div>
    <div class="actions">
      <a class="btn" href="${manifestStremio}">Install in Stremio</a>
      <button class="btn secondary" id="copyBtn" type="button">Copy Local URL</button>
      <button class="btn secondary" id="copyTunnelBtn" type="button" style="display:none;">Copy Tunnel URL</button>
      <button class="btn secondary" id="refreshBtn" type="button">Smart Scan</button>
      <button class="btn secondary" id="deepRefreshBtn" type="button">Deep Re-scan</button>
      <button class="btn danger" id="abortScanBtn" type="button" style="display:none;">Abort Scan</button>
    </div>
  </header>

  <nav class="nav-bar" id="navBar">
    <button class="tab-btn active" data-tab="overview" type="button">Overview &amp; Insights <span class="tab-badge" id="badgeInsights">0</span></button>
    <button class="tab-btn" data-tab="channels" type="button">Live TV <span class="tab-badge" id="badgeChannels">0</span></button>
    <button class="tab-btn" data-tab="vod" type="button">Movies &amp; TV Shows <span class="tab-badge" id="badgeVod">0</span></button>
    <button class="tab-btn" data-tab="sources" type="button">Sources &amp; Probe Lab <span class="tab-badge" id="badgeSources">0</span></button>
    <button class="tab-btn" data-tab="providers" type="button">Providers, Hosts &amp; Scans</button>
    <button class="tab-btn" data-tab="tools" type="button">Tools &amp; System</button>
  </nav>

  <main>
    <div class="scan-bar" id="progressBanner">
      <div class="scan-bar-top">
        <span id="progressText">Loading status...</span>
        <span id="progressEta" class="muted" style="font-size:0.8rem;"></span>
      </div>
      <div class="progress-track"><div class="progress-fill" id="progressFill"></div></div>
    </div>

    <!-- TAB 1: OVERVIEW & INSIGHTS -->
    <section class="tab-panel active" id="tab-overview">
      <div class="grid-kpi" id="kpiGrid"></div>

      <div class="card">
        <div class="card-head">
          <div>
            <h2>Smart Insights &amp; Recommended Actions</h2>
            <div class="card-sub">Automatically analyzed from your database, latest scan, VOD cache, and tunnel health</div>
          </div>
          <div class="actions">
            <button class="btn secondary sm" id="quickReloadVodBtn" type="button">Hot-Reload VOD</button>
            <button class="btn secondary sm" id="quickRegenDryBtn" type="button">Preview doc/tv.txt</button>
            <button class="btn secondary sm" id="quickPruneBtn" type="button">Prune Orphaned</button>
          </div>
        </div>
        <div class="insight-list" id="insightsList">
          <div class="muted" style="font-size:0.85rem;">Analyzing system state...</div>
        </div>
      </div>

      <div class="grid-2">
        <div class="card">
          <div class="card-head">
            <div>
              <h2>4-Stage Verification Funnel</h2>
              <div class="card-sub">Current source progression across all ingested links</div>
            </div>
          </div>
          <div class="bar-list" id="funnelBars"></div>
        </div>

        <div class="card">
          <div class="card-head">
            <div>
              <h2>Top Failure Reasons</h2>
              <div class="card-sub">Click any failure reason to inspect and re-probe those streams</div>
            </div>
          </div>
          <div class="bar-list" id="errorBars"></div>
        </div>
      </div>

      <div class="grid-3">
        <div class="card">
          <div class="card-head"><h2>Active Stream Quality</h2></div>
          <div class="bar-list" id="qualityBars"></div>
        </div>
        <div class="card">
          <div class="card-head"><h2>Protocols &amp; Video Codecs</h2></div>
          <div class="bar-list" id="codecBars"></div>
        </div>
        <div class="card">
          <div class="card-head"><h2>Top Live TV Genres</h2></div>
          <div class="bar-list" id="genreBars"></div>
        </div>
      </div>
    </section>

    <!-- TAB 2: LIVE TV CHANNELS -->
    <section class="tab-panel" id="tab-channels">
      <div class="card">
        <div class="card-head">
          <div>
            <h2>Live TV Channel Explorer</h2>
            <div class="card-sub">Grouped channels as surfaced in Stremio, with per-mirror live probing &amp; enable/disable controls</div>
          </div>
          <a class="btn secondary sm" href="/api/export/m3u" target="_blank" rel="noopener">Download Active M3U</a>
        </div>
        <div class="filters">
          <input id="chSearchInput" type="search" placeholder="Search channel, group, or mirror name... (press /)" />
          <select id="chGenreSelect"><option value="">All Live TV genres</option></select>
        </div>
        <div class="channel-grid" id="channelsGrid"></div>
        <div class="pager">
          <span id="chPageInfo">Page 1</span>
          <div class="actions">
            <button class="btn secondary sm" id="chPrevBtn" type="button">Prev</button>
            <button class="btn secondary sm" id="chNextBtn" type="button">Next</button>
          </div>
        </div>
      </div>
    </section>

    <!-- TAB 3: VOD EXPLORER -->
    <section class="tab-panel" id="tab-vod">
      <div class="card">
        <div class="card-head">
          <div>
            <h2>Movies, TV Shows &amp; NSFW Catalog Explorer</h2>
            <div class="card-sub" id="vodSummaryLine">Browse &amp; search all imported Xtream VOD catalogs surfaced to Stremio</div>
          </div>
          <button class="btn secondary sm" id="vodReloadBtn" type="button">Reload VOD Cache</button>
        </div>
        <div class="subtabs" id="vodSubtabs">
          <button class="subtab active" data-catalog="movies" type="button">Movies</button>
          <button class="subtab" data-catalog="series" type="button">TV Shows</button>
          <button class="subtab" data-catalog="nsfw_movies" type="button">NSFW Movies</button>
          <button class="subtab" data-catalog="nsfw_series" type="button">NSFW TV Shows</button>
        </div>
        <div class="filters">
          <input id="vodSearchInput" type="search" placeholder="Search title, genre, year, director, or cast..." />
          <select id="vodGenreSelect"><option value="">All genres</option></select>
        </div>
        <div class="vod-grid" id="vodGrid"></div>
        <div class="pager">
          <span id="vodPageInfo">Page 1</span>
          <div class="actions">
            <button class="btn secondary sm" id="vodPrevBtn" type="button">Prev</button>
            <button class="btn secondary sm" id="vodNextBtn" type="button">Next</button>
          </div>
        </div>
      </div>
    </section>

    <!-- TAB 4: SOURCES & PROBE LAB -->
    <section class="tab-panel" id="tab-sources">
      <div class="card">
        <div class="card-head">
          <div>
            <h2>Sources &amp; Live Probe Lab</h2>
            <div class="card-sub">Inspect every stream, run live 4-stage verification on a single URL, or toggle active status</div>
          </div>
          <button class="btn secondary sm" id="clearSourceFiltersBtn" type="button">Reset Filters</button>
        </div>
        <div class="filters">
          <input id="searchInput" type="search" placeholder="Search name, group, URL, or error..." />
          <select id="stageSelect">
            <option value="">All stages</option>
            <option value="playable">playable</option>
            <option value="valid_media">valid_media</option>
            <option value="valid_playlist">valid_playlist</option>
            <option value="reachable">reachable</option>
            <option value="dead">dead</option>
          </select>
          <select id="sourceTypeSelect">
            <option value="">All types</option>
            <option value="direct_media">direct_media</option>
            <option value="hls">hls</option>
            <option value="iptv_playlist">iptv_playlist</option>
            <option value="unknown">unknown</option>
          </select>
          <select id="originTypeSelect">
            <option value="">All origins</option>
            <option value="local_doc">local_doc</option>
            <option value="remote_m3u">remote_m3u</option>
          </select>
          <label style="font-size:0.83rem;color:var(--muted);display:inline-flex;align-items:center;gap:5px;">
            <input id="activeOnlyCheck" type="checkbox" /> Active only
          </label>
          <span id="errorFilterChip" class="chip warn" style="display:none;cursor:pointer;" title="Click to clear error filter"></span>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Raw Name</th><th>Type / Origin</th><th>Stage</th><th>Active</th>
                <th>In doc/</th><th>Quality / Latency</th><th>URL</th><th>Last Error</th><th>Actions</th>
              </tr>
            </thead>
            <tbody id="sourcesBody"></tbody>
          </table>
        </div>
        <div class="pager">
          <span id="pageInfo">Page 1</span>
          <div class="actions">
            <button class="btn secondary sm" id="prevPageBtn" type="button">Prev</button>
            <button class="btn secondary sm" id="nextPageBtn" type="button">Next</button>
          </div>
        </div>
      </div>
    </section>

    <!-- TAB 5: PROVIDERS, HOSTS & SCANS -->
    <section class="tab-panel" id="tab-providers">
      <div class="card">
        <div class="card-head">
          <h2>Recent Scans &amp; Telemetry</h2>
        </div>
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
      </div>

      <div class="card">
        <div class="card-head">
          <h2>Expansion Diagnostics (Latest Scan)</h2>
        </div>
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
        <div id="expansionSummary" style="margin-top:10px;color:var(--muted);font-size:0.84rem;"></div>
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
      </div>

      <div class="card">
        <div class="card-head">
          <div>
            <h2>VOD Portals — Speed &amp; Connection Capacity</h2>
            <div class="card-sub">Measured throughput, active/max connections, and expiry from the latest VOD import</div>
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Portal Host</th><th>Speed</th><th>Active / Max Conns</th><th>Status</th><th>Expires</th>
              </tr>
            </thead>
            <tbody id="vodPortalsBody"></tbody>
          </table>
        </div>
      </div>

      <div class="grid-2">
        <div class="card">
          <div class="card-head"><h2>Providers by Active Channels</h2></div>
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
        </div>

        <div class="card">
          <div class="card-head"><h2>Host Telemetry (Top 30)</h2></div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Hostname</th><th>Requests</th><th>Success %</th><th>Timeouts</th>
                  <th>429 / 503</th><th>Resets</th><th>SSRF</th><th>Avg Latency</th>
                </tr>
              </thead>
              <tbody id="hostsBody"></tbody>
            </table>
          </div>
        </div>
      </div>
    </section>

    <!-- TAB 6: TOOLS & SYSTEM -->
    <section class="tab-panel" id="tab-tools">
      <div class="grid-2">
        <div class="card">
          <div class="card-head">
            <div>
              <h2>Regenerate Flattened doc/tv.txt</h2>
              <div class="card-sub">Rebuild doc/tv.txt from the latest committed scan's active playable streams (backs up previous file)</div>
            </div>
          </div>
          <div class="filters">
            <label style="font-size:0.84rem;display:inline-flex;align-items:center;gap:6px;">
              <input id="regenOnePerChannel" type="checkbox" /> Keep only best stream per channel (--one-per-channel)
            </label>
          </div>
          <div class="actions">
            <button class="btn secondary" id="regenDryRunBtn" type="button">Dry-Run Preview</button>
            <button class="btn ok" id="regenWriteBtn" type="button">Write doc/tv.txt</button>
          </div>
          <pre id="regenOutput" class="log-box" style="margin-top:12px;display:none;"></pre>
        </div>

        <div class="card">
          <div class="card-head">
            <div>
              <h2>Export Clean M3U Playlist</h2>
              <div class="card-sub">Download currently active streams directly as a ready-to-use .m3u file</div>
            </div>
          </div>
          <div class="filters">
            <select id="exportGenreSelect"><option value="">All Live TV genres</option></select>
            <label style="font-size:0.84rem;display:inline-flex;align-items:center;gap:6px;">
              <input id="exportOnePerChannel" type="checkbox" /> One stream per channel
            </label>
          </div>
          <div class="actions">
            <button class="btn" id="downloadM3uBtn" type="button">Download .m3u</button>
          </div>
        </div>
      </div>

      <div class="grid-2">
        <div class="card">
          <div class="card-head">
            <div>
              <h2>System Health &amp; Tunnel</h2>
              <div class="card-sub">Live status from data/health.json and data/tunnel-manifest-url.txt</div>
            </div>
          </div>
          <div id="systemHealthBox" class="bar-list"></div>
        </div>

        <div class="card">
          <div class="card-head">
            <div>
              <h2>doc/ Files &amp; Maintenance</h2>
              <div class="card-sub">Local source files, backups, and database cleanup</div>
            </div>
            <button class="btn danger sm" id="toolsPruneBtn" type="button">Prune Orphaned Dead</button>
          </div>
          <div id="docFilesBox" class="table-wrap"></div>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <div>
            <h2>Live Activity Log</h2>
            <div class="card-sub">Recent dashboard actions, probes, scan triggers, and VOD reloads</div>
          </div>
        </div>
        <div id="activityLog" class="log-box"></div>
      </div>
    </section>
  </main>

  <!-- Series Episode Modal -->
  <div class="modal-backdrop" id="seriesModal">
    <div class="modal">
      <div class="modal-head">
        <div>
          <strong id="seriesModalTitle">Series Details</strong>
          <div id="seriesModalSub" class="muted" style="font-size:0.78rem;"></div>
        </div>
        <button class="btn secondary sm" id="closeSeriesModalBtn" type="button">Close</button>
      </div>
      <div class="modal-body" id="seriesModalBody">Loading episodes...</div>
    </div>
  </div>

  <div class="toast-stack" id="toastStack"></div>

  <script>
    const state = {
      activeTab: 'overview',
      adminToken: '',
      statusData: null,
      analyticsData: null,
      // Sources tab
      srcPage: 1,
      srcPageSize: 25,
      srcErrorFilter: '',
      // Channels tab
      chPage: 1,
      chPageSize: 24,
      chGenresLoaded: false,
      // VOD tab
      vodCatalog: 'movies',
      vodPage: 1,
      vodPageSize: 24,
      vodGenresCatalog: null,
      refreshErrorUntil: 0,
      tunnelUrl: null
    };

    function esc(v) {
      return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }

    function fmtNum(n) {
      return Number(n || 0).toLocaleString();
    }

    function fmtBytes(bytes) {
      const b = Number(bytes || 0);
      if (b < 1024) return b + ' B';
      if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
      return (b / (1024 * 1024)).toFixed(2) + ' MB';
    }

    function toast(message, level = 'info') {
      const stack = document.getElementById('toastStack');
      const el = document.createElement('div');
      el.className = 'toast ' + level;
      el.textContent = message;
      stack.appendChild(el);
      setTimeout(() => el.remove(), 5000);
    }

    function authHeaders() {
      return state.adminToken ? { 'X-Admin-Token': state.adminToken } : {};
    }

    async function fetchApi(url, options = {}) {
      const headers = { ...authHeaders(), ...(options.headers || {}) };
      if (options.body && !headers['Content-Type']) {
        headers['Content-Type'] = 'application/json';
      }
      let res = await fetch(url, { ...options, headers });
      if (res.status === 401) {
        const supplied = window.prompt('ADMIN_TOKEN is required. Enter it below:');
        if (supplied) {
          state.adminToken = supplied.trim();
          res = await fetch(url, { ...options, headers: { ...headers, ...authHeaders() } });
        }
      }
      return res;
    }

    function switchTab(tab) {
      state.activeTab = tab;
      document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
      document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === 'tab-' + tab));
      if (tab === 'channels') loadChannels();
      if (tab === 'vod') loadVod();
      if (tab === 'sources') loadSources();
      if (tab === 'overview' || tab === 'tools') loadAnalytics();
    }

    document.getElementById('navBar').addEventListener('click', (e) => {
      const btn = e.target.closest('.tab-btn');
      if (btn) switchTab(btn.dataset.tab);
    });

    function jumpToSourcesFilter({ stage = '', errorFilter = '', search = '', activeOnly = false } = {}) {
      document.getElementById('stageSelect').value = stage;
      document.getElementById('sourceTypeSelect').value = '';
      document.getElementById('originTypeSelect').value = '';
      document.getElementById('searchInput').value = search;
      document.getElementById('activeOnlyCheck').checked = activeOnly;
      state.srcErrorFilter = errorFilter;
      state.srcPage = 1;
      renderErrorFilterChip();
      switchTab('sources');
    }

    function renderErrorFilterChip() {
      const chip = document.getElementById('errorFilterChip');
      if (state.srcErrorFilter) {
        chip.style.display = '';
        chip.textContent = 'Error: ' + state.srcErrorFilter + ' ×';
      } else {
        chip.style.display = 'none';
      }
    }

    document.getElementById('errorFilterChip').addEventListener('click', () => {
      state.srcErrorFilter = '';
      state.srcPage = 1;
      renderErrorFilterChip();
      loadSources();
    });

    async function loadStatus() {
      const res = await fetchApi('/api/status');
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      state.statusData = data;
      const c = data.counts || {};
      const p = data.progress || {};
      const v = data.vod || { movies: 0, series: 0, adultMovies: 0, adultSeries: 0, portals: 0 };
      const surf = data.surfacing || {};

      // Buttons & scan progress bar
      const running = Boolean(p.running);
      document.getElementById('refreshBtn').disabled = running;
      document.getElementById('deepRefreshBtn').disabled = running;
      document.getElementById('abortScanBtn').style.display = running ? '' : 'none';

      let pct = 0;
      let etaText = '';
      if (running) {
        const totalWork = Math.max(1, (p.totalQueued || 0) + (p.playbackQueued || 0));
        const doneWork = (p.httpCompleted || 0) + (p.playbackCompleted || 0);
        pct = Math.min(100, Math.round((doneWork / totalWork) * 100));
        if (p.startedAt && doneWork > 0) {
          const elapsedSec = Math.max(1, (Date.now() - Date.parse(p.startedAt)) / 1000);
          const rate = doneWork / elapsedSec;
          const remSec = Math.round(Math.max(0, totalWork - doneWork) / Math.max(0.1, rate));
          etaText = pct + '% • ' + rate.toFixed(1) + ' ops/s • ETA ~' + (remSec >= 60 ? Math.ceil(remSec / 60) + 'm' : remSec + 's');
        } else {
          etaText = pct + '%';
        }
      } else {
        pct = 100;
        etaText = 'All ' + fmtNum(surf.totalItems || 0) + ' items surfaced across ' + (surf.catalogCount || 1) + ' Stremio catalog(s)';
      }

      document.getElementById('progressFill').style.width = pct + '%';
      document.getElementById('progressEta').textContent = etaText;
      if (Date.now() >= state.refreshErrorUntil) {
        document.getElementById('progressText').textContent = running
          ? 'Scanning (' + p.phase + '): HTTP ' + fmtNum(p.httpCompleted) + '/' + fmtNum(p.totalQueued) +
            ' • Stage 4 ' + fmtNum(p.playbackCompleted) + '/' + fmtNum(p.playbackQueued) +
            ' • Playable ' + fmtNum(p.playableFound)
          : 'Ready — serving ' + fmtNum(c.active_channels) + ' Live TV channels (' + fmtNum(c.active_sources) + ' streams) + ' +
            fmtNum(v.movies) + ' movies + ' + fmtNum(v.series) + ' TV shows';
      }

      document.getElementById('configSummary').textContent =
        '• Grouping: ' + data.config.groupingMode +
        ' • HLS Pref: ' + (data.config.xtreamPreferHls ? 'on' : 'off') +
        ' • Relay: ' + (data.config.enableStreamRelay ? 'on' : 'off') +
        ' • EPG: ' + (data.config.enableEpg ? 'on' : 'off') +
        (data.config.minLiveHeight > 0 ? ' • MinRes: ' + data.config.minLiveHeight + 'p' : '');

      // Tunnel copy button
      state.tunnelUrl = data.tunnel?.manifestUrl || null;
      document.getElementById('copyTunnelBtn').style.display = state.tunnelUrl ? '' : 'none';

      // Health strip chips
      const healthChecks = data.health?.checks || [];
      const healthChips = [];
      if (healthChecks.length > 0) {
        for (const h of healthChecks) {
          healthChips.push(
            '<span class="chip ' + (h.ok ? 'ok' : 'bad') + '"><span class="dot"></span>' +
            esc(h.name) + (h.latencyMs != null ? ' ' + h.latencyMs + 'ms' : '') + '</span>'
          );
        }
      } else {
        healthChips.push('<span class="chip ok"><span class="dot"></span>Addon Online</span>');
      }
      if (v.movies + v.series > 0) {
        healthChips.push('<span class="chip ok"><span class="dot"></span>VOD ' + fmtNum(v.portals) + ' portals</span>');
      }
      document.getElementById('healthStrip').innerHTML = healthChips.join('');

      // Tab badges
      const actionableInsights = (data.insights || []).filter((i) => i.severity !== 'ok').length;
      document.getElementById('badgeInsights').textContent = String(actionableInsights);
      document.getElementById('badgeChannels').textContent = fmtNum(c.active_channels || 0);
      document.getElementById('badgeVod').textContent = fmtNum((v.movies || 0) + (v.series || 0));
      document.getElementById('badgeSources').textContent = fmtNum(c.total_sources || 0);

      // KPI Grid
      const kpis = [
        ['Total Surfaced', fmtNum(surf.totalItems || 0), (surf.catalogCount || 1) + ' Stremio catalogs', 'accent'],
        ['Live TV Channels', fmtNum(c.active_channels || 0), fmtNum(c.active_sources || 0) + ' active streams', 'ok'],
        ['Movies (VOD)', fmtNum((v.movies || 0) - (v.adultMovies || 0)), fmtNum(v.adultMovies || 0) + ' NSFW movies', 'accent'],
        ['TV Shows (VOD)', fmtNum((v.series || 0) - (v.adultSeries || 0)), fmtNum(v.adultSeries || 0) + ' NSFW shows', 'purple'],
        ['Stage 4 Playable', fmtNum(c.playable_sources || 0), fmtNum(c.valid_media_sources || 0) + ' valid_media', 'ok'],
        ['Dead Sources', fmtNum(c.dead_sources || 0), fmtNum(c.iptv_playlists || 0) + ' IPTV playlists', 'bad'],
        ['Active Providers', fmtNum((data.providerBreakdown || []).length), 'distinct stream hosts', '']
      ];
      document.getElementById('kpiGrid').innerHTML = kpis.map(([label, val, meta, cls]) =>
        '<div class="kpi-card"><div class="kpi-label">' + esc(label) + '</div>' +
        '<div class="kpi-val ' + cls + '">' + esc(val) + '</div>' +
        '<div class="kpi-meta">' + esc(meta) + '</div></div>'
      ).join('');

      // Smart Insights
      const insights = data.insights || [];
      document.getElementById('insightsList').innerHTML = insights.length
        ? insights.map((ins, idx) =>
            '<div class="insight ' + esc(ins.severity) + '">' +
              '<div><div class="insight-title">' + esc(ins.title) + '</div>' +
              '<div class="insight-detail">' + esc(ins.detail) + '</div></div>' +
              (ins.action ? '<button class="btn secondary sm" data-insight-idx="' + idx + '" type="button">' + esc(ins.action.label) + '</button>' : '') +
            '</div>'
          ).join('')
        : '<div class="muted" style="font-size:0.85rem;">No alerts — everything looks healthy.</div>';

      // Scans table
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
      ).join('') || '<tr><td colspan="12" class="muted">No scans yet</td></tr>';

      // Expansion Diagnostics (preserving exact IDs)
      const latestScan = (data.recentScans || []).find((s) => s.expansion_diagnostics) || (data.recentScans || [])[0];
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
        : '<tr><td colspan="7" class="muted">No expansion diagnostics for the latest scan</td></tr>';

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
        ? limitedPlaylists.map((pl) =>
            '<tr>' +
              '<td>' + esc(pl.host) + '</td>' +
              '<td>' + esc(pl.entriesSeen) + '</td>' +
              '<td>' + esc(pl.parseLimit) + '</td>' +
              '<td>' + (pl.truncated ? 'yes' : 'no') + '</td>' +
              '<td>' + (pl.parseCapped ? 'yes' : 'no') + '</td>' +
            '</tr>'
          ).join('')
        : '<tr><td colspan="5" class="muted">No playlists hit the parse or byte cap</td></tr>';

      // VOD Portal Telemetry
      document.getElementById('vodPortalsBody').innerHTML = (v.portalTelemetry || []).map((vp) =>
        '<tr>' +
          '<td>' + esc(vp.host) + '</td>' +
          '<td>' + (vp.kbPerSec != null ? esc(vp.kbPerSec >= 1024 ? (vp.kbPerSec / 1024).toFixed(1) + ' MB/s' : vp.kbPerSec + ' KB/s') : '-') + '</td>' +
          '<td>' + (vp.maxConnections != null ? esc((vp.activeCons ?? 0) + ' / ' + vp.maxConnections) : '-') + '</td>' +
          '<td>' + esc(vp.status || '-') + '</td>' +
          '<td class="muted">' + esc(vp.expDate ? vp.expDate.slice(0, 10) : '-') + '</td>' +
        '</tr>'
      ).join('') || '<tr><td colspan="5" class="muted">No VOD portal telemetry yet — run npm run import:vod</td></tr>';

      // Providers by Active Channels
      document.getElementById('providersBody').innerHTML = (data.providerBreakdown || []).map((pr) =>
        '<tr>' +
          '<td>' + esc(pr.hostname) + '</td>' +
          '<td>' + esc(pr.activeChannels) + '</td>' +
          '<td>' + esc(pr.activeStreams) + '</td>' +
        '</tr>'
      ).join('') || '<tr><td colspan="3" class="muted">No active providers</td></tr>';

      // Host Telemetry
      document.getElementById('hostsBody').innerHTML = (data.hostStats || []).map((h) => {
        const rate = h.total_requests > 0 ? Math.round((h.success_count / h.total_requests) * 100) : 0;
        const rateCls = rate >= 80 ? 'ok' : rate >= 40 ? 'warn' : 'bad';
        return '<tr>' +
          '<td>' + esc(h.hostname) + '</td>' +
          '<td>' + esc(h.total_requests) + '</td>' +
          '<td class="' + rateCls + '">' + rate + '% (' + esc(h.success_count) + ')</td>' +
          '<td>' + esc(h.timeouts) + '</td>' +
          '<td>' + esc(h.rate_limited_429) + '</td>' +
          '<td>' + esc(h.conn_resets) + '</td>' +
          '<td>' + esc(h.ssrf_blocked) + '</td>' +
          '<td>' + (h.avg_latency_ms != null ? esc(h.avg_latency_ms) + 'ms' : '-') + '</td>' +
        '</tr>';
      }).join('') || '<tr><td colspan="8" class="muted">No host telemetry yet</td></tr>';

      // Activity Log
      document.getElementById('activityLog').innerHTML = (data.activity || []).length
        ? (data.activity || []).map((ev) =>
            '<div><span class="muted">[' + esc((ev.at || '').replace('T', ' ').slice(0, 19)) + ']</span> ' +
            '<span class="' + esc(ev.level || '') + '">' + esc(ev.message) + '</span></div>'
          ).join('')
        : '<div class="muted">No activity recorded yet.</div>';

      return running;
    }

    function renderBarList(elId, rows, { color = '', clickable = false, emptyText = 'No data yet' } = {}) {
      const el = document.getElementById(elId);
      if (!rows || rows.length === 0) {
        el.innerHTML = '<div class="muted" style="font-size:0.83rem;">' + esc(emptyText) + '</div>';
        return;
      }
      const maxVal = Math.max(1, ...rows.map((r) => r.value));
      el.innerHTML = rows.map((r, i) => {
        const pct = Math.max(2, Math.round((r.value / maxVal) * 100));
        const fillCls = r.color || color;
        return '<div class="bar-row' + (clickable ? ' clickable' : '') + '"' +
          (clickable ? ' data-bar-idx="' + i + '"' : '') + '>' +
          '<div class="bar-meta"><span>' + esc(r.label) + '</span><span class="muted">' + esc(r.rightLabel || fmtNum(r.value)) + '</span></div>' +
          '<div class="bar-track"><div class="bar-fill ' + esc(fillCls) + '" style="width:' + pct + '%"></div></div>' +
        '</div>';
      }).join('');
    }

    async function loadAnalytics() {
      const res = await fetchApi('/api/analytics');
      if (!res.ok) return;
      const data = await res.json();
      state.analyticsData = data;
      const c = data.counts || {};
      const total = Math.max(1, c.total_sources || 0);

      renderBarList('funnelBars', [
        { label: 'Total Ingested Sources', value: c.total_sources || 0, rightLabel: fmtNum(c.total_sources || 0) + ' (100%)', color: '' },
        { label: 'Stage 1+ Reachable / Playlists', value: (c.reachable_sources || 0) + (c.valid_playlist_sources || 0) + (c.valid_media_sources || 0) + (c.playable_sources || 0), rightLabel: fmtNum((c.reachable_sources || 0) + (c.valid_playlist_sources || 0) + (c.valid_media_sources || 0) + (c.playable_sources || 0)), color: '' },
        { label: 'Stage 3+ Valid Media', value: (c.valid_media_sources || 0) + (c.playable_sources || 0), rightLabel: fmtNum((c.valid_media_sources || 0) + (c.playable_sources || 0)), color: 'warn' },
        { label: 'Stage 4 Playable Verified', value: c.playable_sources || 0, rightLabel: fmtNum(c.playable_sources || 0) + ' (' + Math.round(((c.playable_sources || 0) / total) * 100) + '%)', color: 'ok' },
        { label: 'Active in Stremio', value: c.active_sources || 0, rightLabel: fmtNum(c.active_sources || 0) + ' streams / ' + fmtNum(c.active_channels || 0) + ' channels', color: 'ok' }
      ]);

      renderBarList('errorBars', (data.topErrors || []).map((e) => ({
        label: '[' + e.stage + '] ' + e.error,
        value: e.count,
        rightLabel: fmtNum(e.count),
        color: e.stage === 'valid_media' ? 'warn' : 'bad'
      })), { clickable: true, emptyText: 'No failing sources in doc/' });

      renderBarList('qualityBars', (data.qualities || []).map((q) => ({
        label: q.label,
        value: q.count,
        color: q.label.includes('2160') || q.label.includes('1080') ? 'ok' : q.label.includes('720') ? '' : 'warn'
      })), { emptyText: 'No active streams' });

      const protoAndCodecs = [
        ...(data.protocols || []).map((p) => ({ label: 'Protocol: ' + p.label, value: p.count, color: 'purple' })),
        ...(data.videoCodecs || []).slice(0, 6).map((vc) => ({ label: 'Video: ' + vc.label, value: vc.count, color: '' }))
      ];
      renderBarList('codecBars', protoAndCodecs, { emptyText: 'No active streams' });

      renderBarList('genreBars', (data.topLiveGenres || []).slice(0, 10).map((g) => ({
        label: g.genre,
        value: g.channels,
        rightLabel: fmtNum(g.channels) + ' ch (' + fmtNum(g.streams) + ' streams)',
        color: 'ok'
      })), { clickable: true, emptyText: 'No active Live TV genres' });

      // Populate export genre dropdown + tools boxes
      const exportSel = document.getElementById('exportGenreSelect');
      const prevExport = exportSel.value;
      const allTvGenres = data.liveGenres || [];
      exportSel.innerHTML = '<option value="">All Live TV genres (' + allTvGenres.length + ')</option>' +
        allTvGenres.map((g) => '<option value="' + esc(g) + '">' + esc(g) + '</option>').join('');
      if (prevExport && allTvGenres.includes(prevExport)) exportSel.value = prevExport;

      // System health & tunnel box
      const healthRows = [];
      if (data.tunnel?.manifestUrl) {
        healthRows.push('<div class="banner"><span><strong>Public Tunnel:</strong> <code>' + esc(data.tunnel.maskedUrl) + '</code></span><button class="btn secondary sm" id="toolsCopyTunnelBtn" type="button">Copy Full URL</button></div>');
      } else {
        healthRows.push('<div class="banner"><span class="muted">No public tunnel URL found in data/tunnel-manifest-url.txt</span></div>');
      }
      if (data.health) {
        healthRows.push('<div class="muted" style="font-size:0.78rem;">Last health check: ' + esc(data.health.checkedAt || '-') + ' (overall: ' + esc(data.health.overall || '-') + ')</div>');
        for (const chk of (data.health.checks || [])) {
          healthRows.push('<div class="insight ' + (chk.ok ? 'ok' : 'critical') + '"><span>' + esc(chk.name) + '</span><span>' + (chk.ok ? 'OK • ' + chk.latencyMs + 'ms' : 'DOWN • ' + esc(chk.error || '')) + '</span></div>');
        }
      }
      if (data.vodRefreshReport) {
        const rep = data.vodRefreshReport;
        healthRows.push(
          '<div class="insight"><div><div class="insight-title">Last VOD Refresh (' + esc((rep.generatedAt || '').slice(0, 19).replace('T', ' ')) + ')</div>' +
          '<div class="insight-detail">Added +' + fmtNum(rep.addedMovies) + ' movies / +' + fmtNum(rep.addedSeries) + ' series • Totals: ' +
          fmtNum(rep.totals?.movies) + ' movies, ' + fmtNum(rep.totals?.series) + ' series</div></div></div>'
        );
      }
      document.getElementById('systemHealthBox').innerHTML = healthRows.join('');
      document.getElementById('toolsCopyTunnelBtn')?.addEventListener('click', () => copyText(data.tunnel.manifestUrl, 'Tunnel manifest URL copied!'));

      // doc/ files box
      const files = data.docFiles || [];
      document.getElementById('docFilesBox').innerHTML =
        '<div class="muted" style="font-size:0.8rem;margin-bottom:8px;">Backups in data/backups/: <strong>' + fmtNum(data.backupCount || 0) +
        '</strong> • Prunable orphaned rows: <strong>' + fmtNum(data.healthFlags?.prunableInactive || 0) + '</strong></div>' +
        '<table><thead><tr><th>File in doc/</th><th>Size</th><th>Modified</th></tr></thead><tbody>' +
        (files.length
          ? files.map((f) => '<tr><td><code>' + esc(f.name) + '</code></td><td>' + fmtBytes(f.size) + '</td><td class="muted">' + esc((f.mtime || '').slice(0, 19).replace('T', ' ')) + '</td></tr>').join('')
          : '<tr><td colspan="3" class="muted">No playlist files found in doc/</td></tr>') +
        '</tbody></table>';
    }

    // Click handlers for Smart Insights & Analytics bars
    document.getElementById('insightsList').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-insight-idx]');
      if (!btn || !state.statusData) return;
      const ins = (state.statusData.insights || [])[Number(btn.dataset.insightIdx)];
      if (!ins?.action) return;
      const act = ins.action;
      if (act.type === 'filter_sources') {
        jumpToSourcesFilter({ stage: act.stage || '', errorFilter: act.errorFilter || '', activeOnly: Boolean(act.activeOnly) });
      } else if (act.type === 'prune_dead') {
        runPruneDead();
      } else if (act.type === 'deep_scan') {
        triggerScan(true);
      } else if (act.type === 'reload_vod') {
        runVodReload();
      } else if (act.type === 'tab') {
        switchTab(act.tab);
      }
    });

    document.getElementById('errorBars').addEventListener('click', (e) => {
      const row = e.target.closest('.bar-row[data-bar-idx]');
      if (!row || !state.analyticsData) return;
      const errObj = (state.analyticsData.topErrors || [])[Number(row.dataset.barIdx)];
      if (!errObj) return;
      jumpToSourcesFilter({ stage: errObj.stage, errorFilter: errObj.error.replace(/\.\.\.$/, '') });
    });

    document.getElementById('genreBars').addEventListener('click', (e) => {
      const row = e.target.closest('.bar-row[data-bar-idx]');
      if (!row || !state.analyticsData) return;
      const g = (state.analyticsData.topLiveGenres || [])[Number(row.dataset.barIdx)];
      if (!g) return;
      switchTab('channels');
      setTimeout(() => {
        const sel = document.getElementById('chGenreSelect');
        if ([...sel.options].some((o) => o.value === g.genre)) {
          sel.value = g.genre;
          state.chPage = 1;
          loadChannels();
        }
      }, 50);
    });

    // ---- TAB 2: LIVE TV CHANNELS ----
    async function loadChannels() {
      const params = new URLSearchParams({ page: String(state.chPage), pageSize: String(state.chPageSize) });
      const genre = document.getElementById('chGenreSelect').value;
      const search = document.getElementById('chSearchInput').value.trim();
      if (genre) params.set('genre', genre);
      if (search) params.set('search', search);

      const res = await fetchApi('/api/channels?' + params.toString());
      if (!res.ok) return;
      const data = await res.json();

      const sel = document.getElementById('chGenreSelect');
      if (!state.chGenresLoaded && Array.isArray(data.genres)) {
        state.chGenresLoaded = true;
        const cur = sel.value;
        sel.innerHTML = '<option value="">All Live TV genres (' + data.genres.length + ')</option>' +
          data.genres.map((g) => '<option value="' + esc(g) + '">' + esc(g) + '</option>').join('');
        if (cur) sel.value = cur;
      }

      const totalPages = Math.max(1, Math.ceil((data.total || 0) / state.chPageSize));
      if (state.chPage > totalPages) { state.chPage = totalPages; return loadChannels(); }
      document.getElementById('chPageInfo').textContent = 'Page ' + state.chPage + ' of ' + totalPages + ' (' + fmtNum(data.total) + ' channels)';
      document.getElementById('chPrevBtn').disabled = state.chPage <= 1;
      document.getElementById('chNextBtn').disabled = state.chPage >= totalPages;

      document.getElementById('channelsGrid').innerHTML = (data.items || []).length
        ? data.items.map((ch) => {
            const initials = (ch.name || '?').slice(0, 2).toUpperCase();
            const logoHtml = ch.logo
              ? '<img class="channel-logo" src="' + esc(ch.logo) + '" alt="" loading="lazy" onerror="this.style.display=\\'none\\'" />'
              : '<div class="channel-logo-ph">' + esc(initials) + '</div>';
            const mirrorsHtml = (ch.streams || []).map((s) =>
              '<div class="mirror-row">' +
                '<div style="min-width:0;flex:1;">' +
                  '<div style="font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="' + esc(s.rawName) + '">' + esc(s.rawName) + '</div>' +
                  '<div class="muted">' + esc([s.sourceType, s.resolution, s.videoCodec, s.latencyMs != null ? s.latencyMs + 'ms' : null, s.hasHeaders ? 'headers' : null].filter(Boolean).join(' • ')) + '</div>' +
                '</div>' +
                '<div class="actions">' +
                  '<button class="btn secondary sm" data-probe-id="' + s.id + '" type="button">Probe</button>' +
                  '<button class="btn danger sm" data-toggle-id="' + s.id + '" data-next-active="0" type="button">Hide</button>' +
                '</div>' +
              '</div>'
            ).join('');
            return '<div class="channel-card">' +
              '<div class="channel-top">' + logoHtml +
                '<div style="min-width:0;flex:1;">' +
                  '<div style="font-weight:700;font-size:0.9rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="' + esc(ch.name) + '">' + esc(ch.name) + '</div>' +
                  '<div class="muted" style="font-size:0.76rem;">' + esc(ch.group) + ' • ' + ch.streamCount + ' mirror' + (ch.streamCount === 1 ? '' : 's') + '</div>' +
                  '<div style="margin-top:4px;display:flex;gap:5px;flex-wrap:wrap;">' +
                    (ch.bestResolution ? '<span class="pill playable">' + esc(ch.bestResolution) + '</span>' : '') +
                    (ch.bestSourceType ? '<span class="pill ' + esc(ch.bestSourceType) + '">' + esc(ch.bestSourceType) + '</span>' : '') +
                    (ch.bestLatencyMs != null ? '<span class="pill">' + esc(ch.bestLatencyMs) + 'ms</span>' : '') +
                    (ch.inGrace ? '<span class="pill valid_media">Grace</span>' : '') +
                  '</div>' +
                '</div>' +
              '</div>' +
              '<div class="mirror-list">' + mirrorsHtml + '</div>' +
            '</div>';
          }).join('')
        : '<div class="muted">No matching Live TV channels</div>';
    }

    // ---- TAB 3: VOD EXPLORER ----
    async function loadVod() {
      const params = new URLSearchParams({
        catalog: state.vodCatalog,
        page: String(state.vodPage),
        pageSize: String(state.vodPageSize)
      });
      const genre = document.getElementById('vodGenreSelect').value;
      const search = document.getElementById('vodSearchInput').value.trim();
      if (genre && state.vodGenresCatalog === state.vodCatalog) params.set('genre', genre);
      if (search) params.set('search', search);

      const res = await fetchApi('/api/vod/browse?' + params.toString());
      if (!res.ok) return;
      const data = await res.json();

      if (state.vodGenresCatalog !== state.vodCatalog) {
        state.vodGenresCatalog = state.vodCatalog;
        const sel = document.getElementById('vodGenreSelect');
        sel.innerHTML = '<option value="">All genres (' + (data.genres || []).length + ')</option>' +
          (data.genres || []).map((g) => '<option value="' + esc(g) + '">' + esc(g) + '</option>').join('');
      }

      const totalPages = Math.max(1, Math.ceil((data.total || 0) / state.vodPageSize));
      if (state.vodPage > totalPages) { state.vodPage = totalPages; return loadVod(); }
      document.getElementById('vodPageInfo').textContent = 'Page ' + state.vodPage + ' of ' + totalPages + ' (' + fmtNum(data.total) + ' items)';
      document.getElementById('vodPrevBtn').disabled = state.vodPage <= 1;
      document.getElementById('vodNextBtn').disabled = state.vodPage >= totalPages;

      const isSeries = state.vodCatalog.includes('series');
      document.getElementById('vodGrid').innerHTML = (data.items || []).length
        ? data.items.map((item) => {
            const poster = item.poster
              ? '<img class="vod-poster" src="' + esc(item.poster) + '" alt="" loading="lazy" onerror="this.outerHTML=\\'<div class=vod-poster-ph>No Poster</div>\\'" />'
              : '<div class="vod-poster-ph">' + esc(item.name) + '</div>';
            return '<div class="vod-card' + (isSeries ? ' clickable' : '') + '"' +
              (isSeries ? ' data-series-id="' + esc(item.id) + '"' : '') + '>' +
              poster +
              '<div class="vod-body">' +
                '<div class="vod-title" title="' + esc(item.name) + '">' + esc(item.name) + '</div>' +
                '<div class="vod-sub"><span>' + esc(item.year || '') + '</span><span>' + (item.rating ? '★ ' + esc(item.rating) : '') + '</span></div>' +
                '<div class="muted" style="font-size:0.71rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="' + esc(item.group || '') + '">' + esc(item.group || '') + '</div>' +
              '</div>' +
            '</div>';
          }).join('')
        : '<div class="muted">No VOD items in this catalog. Run <code>npm run import:vod</code> to import movies &amp; TV shows.</div>';
    }

    document.getElementById('vodSubtabs').addEventListener('click', (e) => {
      const btn = e.target.closest('.subtab');
      if (!btn) return;
      state.vodCatalog = btn.dataset.catalog;
      state.vodPage = 1;
      document.querySelectorAll('#vodSubtabs .subtab').forEach((b) => b.classList.toggle('active', b === btn));
      loadVod();
    });

    document.getElementById('vodGrid').addEventListener('click', async (e) => {
      const card = e.target.closest('.vod-card[data-series-id]');
      if (!card) return;
      const id = card.dataset.seriesId;
      const modal = document.getElementById('seriesModal');
      document.getElementById('seriesModalTitle').textContent = 'Loading series...';
      document.getElementById('seriesModalSub').textContent = id;
      document.getElementById('seriesModalBody').innerHTML = '<div class="muted">Fetching episodes from Xtream portal...</div>';
      modal.classList.add('open');

      try {
        const res = await fetchApi('/api/vod/series/' + encodeURIComponent(id));
        const data = await res.json();
        if (!res.ok || !data.meta) throw new Error(data.error || 'Series unavailable');
        const m = data.meta;
        document.getElementById('seriesModalTitle').textContent = m.name + (m.releaseInfo ? ' (' + m.releaseInfo + ')' : '');
        document.getElementById('seriesModalSub').textContent = [m.genres?.join(', '), m.imdbRating ? '★ ' + m.imdbRating : null, (m.videos || []).length + ' episodes'].filter(Boolean).join(' • ');

        const bySeason = new Map();
        for (const v of (m.videos || [])) {
          const k = v.season ?? 1;
          if (!bySeason.has(k)) bySeason.set(k, []);
          bySeason.get(k).push(v);
        }
        const parts = [];
        if (m.description) parts.push('<div style="font-size:0.85rem;color:var(--muted);">' + esc(m.description) + '</div>');
        for (const [season, eps] of [...bySeason.entries()].sort((a, b) => a[0] - b[0])) {
          parts.push('<div><h3 style="margin:6px 0;font-size:0.9rem;">Season ' + esc(season) + ' (' + eps.length + ')</h3>' +
            '<table><thead><tr><th>Ep</th><th>Title</th><th>Overview</th></tr></thead><tbody>' +
            eps.map((ep) => '<tr><td>E' + esc(ep.episode) + '</td><td><strong>' + esc(ep.title) + '</strong></td><td class="muted">' + esc(ep.overview || '') + '</td></tr>').join('') +
            '</tbody></table></div>');
        }
        document.getElementById('seriesModalBody').innerHTML = parts.join('') || '<div class="muted">No episodes returned by portal.</div>';
      } catch (err) {
        document.getElementById('seriesModalBody').innerHTML = '<div class="bad">Failed to load series: ' + esc(err.message) + '</div>';
      }
    });

    document.getElementById('closeSeriesModalBtn').addEventListener('click', () => {
      document.getElementById('seriesModal').classList.remove('open');
    });
    document.getElementById('seriesModal').addEventListener('click', (e) => {
      if (e.target.id === 'seriesModal') e.target.classList.remove('open');
    });

    // ---- TAB 4: SOURCES & PROBE LAB ----
    async function loadSources() {
      const params = new URLSearchParams({
        page: String(state.srcPage),
        pageSize: String(state.srcPageSize)
      });
      const stage = document.getElementById('stageSelect').value;
      const sourceType = document.getElementById('sourceTypeSelect').value;
      const originType = document.getElementById('originTypeSelect').value;
      const search = document.getElementById('searchInput').value.trim();
      const activeOnly = document.getElementById('activeOnlyCheck').checked;
      if (stage) params.set('stage', stage);
      if (sourceType) params.set('sourceType', sourceType);
      if (originType) params.set('originType', originType);
      if (search) params.set('search', search);
      if (activeOnly) params.set('activeOnly', '1');
      if (state.srcErrorFilter) params.set('errorFilter', state.srcErrorFilter);

      const res = await fetchApi('/api/sources?' + params.toString());
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      const totalPages = Math.max(1, Math.ceil((data.total || 0) / state.srcPageSize));
      if (state.srcPage > totalPages) {
        state.srcPage = totalPages;
        return loadSources();
      }
      document.getElementById('pageInfo').textContent = 'Page ' + state.srcPage + ' of ' + totalPages + ' (' + fmtNum(data.total) + ' total)';
      document.getElementById('prevPageBtn').disabled = state.srcPage <= 1;
      document.getElementById('nextPageBtn').disabled = state.srcPage >= totalPages;

      document.getElementById('sourcesBody').innerHTML = (data.items || []).map((s) =>
        '<tr>' +
          '<td><strong>' + esc(s.raw_name) + '</strong><div style="font-size:0.75rem;" class="muted">' + esc(s.raw_group || 'General') + '</div></td>' +
          '<td>' + esc(s.source_type) + '<div style="font-size:0.74rem;" class="muted">' + esc(s.origin_type) + '</div></td>' +
          '<td><span class="pill ' + esc(s.stage) + '">' + esc(s.stage) + '</span></td>' +
          '<td>' + (s.is_active ? '<span class="ok">Yes</span>' : 'No') + '</td>' +
          '<td>' + (s.present_in_doc ? 'Yes' : '<span class="warn">Missing</span>') + '</td>' +
          '<td>' + esc([s.resolution, s.video_codec, s.latency_ms != null ? s.latency_ms + 'ms' : null].filter(Boolean).join(' • ') || '-') + '</td>' +
          '<td class="url-cell">' + esc(s.url) + '</td>' +
          '<td style="max-width:210px;color:var(--bad);font-size:0.76rem;">' + esc(s.last_error || '') + '</td>' +
          '<td style="white-space:nowrap;">' +
            '<div class="actions">' +
              '<button class="btn secondary sm" data-probe-id="' + s.id + '" type="button">Probe</button>' +
              '<button class="btn ' + (s.is_active ? 'danger' : 'ok') + ' sm" data-toggle-id="' + s.id + '" data-next-active="' + (s.is_active ? '0' : '1') + '" type="button">' + (s.is_active ? 'Disable' : 'Enable') + '</button>' +
            '</div>' +
          '</td>' +
        '</tr>'
      ).join('') || '<tr><td colspan="9" class="muted">No matching sources</td></tr>';
    }

    // Delegate Probe & Toggle clicks across both Channels and Sources tabs
    document.body.addEventListener('click', async (e) => {
      const probeBtn = e.target.closest('button[data-probe-id]');
      if (probeBtn) {
        const id = probeBtn.dataset.probeId;
        const origText = probeBtn.textContent;
        probeBtn.disabled = true;
        probeBtn.textContent = 'Probing...';
        try {
          const res = await fetchApi('/api/sources/' + id + '/probe', { method: 'POST' });
          const body = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(body.error || 'HTTP ' + res.status);
          const obs = body.result || {};
          toast(
            'Source #' + id + ': ' + obs.stage +
            (obs.resolution ? ' (' + obs.resolution + ')' : '') +
            (obs.latencyMs != null ? ' • ' + obs.latencyMs + 'ms' : '') +
            (obs.error ? ' — ' + obs.error : ''),
            obs.stage === 'playable' ? 'ok' : obs.stage === 'dead' ? 'bad' : 'warn'
          );
          await loadStatus();
          if (state.activeTab === 'sources') await loadSources();
          if (state.activeTab === 'channels') await loadChannels();
        } catch (err) {
          toast('Probe failed: ' + err.message, 'bad');
        } finally {
          probeBtn.disabled = false;
          probeBtn.textContent = origText;
        }
        return;
      }

      const toggleBtn = e.target.closest('button[data-toggle-id]');
      if (toggleBtn) {
        const id = toggleBtn.dataset.toggleId;
        const active = toggleBtn.dataset.nextActive === '1';
        toggleBtn.disabled = true;
        try {
          const res = await fetchApi('/api/sources/' + id + '/toggle', {
            method: 'POST',
            body: JSON.stringify({ active })
          });
          const body = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(body.error || 'HTTP ' + res.status);
          toast('Source #' + id + (active ? ' enabled in Stremio' : ' disabled'), active ? 'ok' : 'warn');
          await loadStatus();
          if (state.activeTab === 'sources') await loadSources();
          if (state.activeTab === 'channels') await loadChannels();
        } catch (err) {
          toast('Toggle failed: ' + err.message, 'bad');
        } finally {
          toggleBtn.disabled = false;
        }
      }
    });

    // ---- CONTROL ACTIONS ----
    async function copyText(text, msg) {
      try {
        await navigator.clipboard?.writeText(text);
        toast(msg, 'ok');
      } catch {
        toast('Could not access clipboard', 'warn');
      }
    }

    document.getElementById('copyBtn').addEventListener('click', () =>
      copyText(document.getElementById('manifestUrl').textContent, 'Local manifest URL copied!')
    );
    document.getElementById('copyTunnelBtn').addEventListener('click', () => {
      if (state.tunnelUrl) copyText(state.tunnelUrl, 'Public tunnel manifest URL copied!');
    });

    async function triggerScan(includeRecentlyDead) {
      const btn = includeRecentlyDead ? document.getElementById('deepRefreshBtn') : document.getElementById('refreshBtn');
      btn.disabled = true;
      try {
        const res = await fetchApi('/api/refresh', {
          method: 'POST',
          body: JSON.stringify({ includeRecentlyDead })
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) {
          state.refreshErrorUntil = Date.now() + 8000;
          document.getElementById('progressText').textContent = 'Refresh failed (' + res.status + '): ' + (body.error || 'unknown error');
          toast('Scan failed: ' + (body.error || res.status), 'bad');
          btn.disabled = false;
          return;
        }
        state.refreshErrorUntil = 0;
        toast(includeRecentlyDead ? 'Deep re-scan started (including recently dead)' : 'Smart scan started', 'ok');
        await loadStatus();
      } catch (err) {
        state.refreshErrorUntil = Date.now() + 8000;
        toast('Scan request failed: ' + err.message, 'bad');
        btn.disabled = false;
      }
    }

    document.getElementById('refreshBtn').addEventListener('click', () => triggerScan(false));
    document.getElementById('deepRefreshBtn').addEventListener('click', () => triggerScan(true));

    document.getElementById('abortScanBtn').addEventListener('click', async () => {
      const res = await fetchApi('/api/scan/abort', { method: 'POST' });
      const body = await res.json().catch(() => ({}));
      toast(res.ok ? 'Abort signal sent to active scan' : ('Abort failed: ' + (body.error || res.status)), res.ok ? 'warn' : 'bad');
      await loadStatus();
    });

    async function runVodReload() {
      const res = await fetchApi('/api/vod/reload', { method: 'POST' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) { toast('VOD reload failed: ' + (body.error || res.status), 'bad'); return; }
      toast('VOD cache reloaded: ' + fmtNum(body.counts?.movies) + ' movies, ' + fmtNum(body.counts?.series) + ' series', 'ok');
      state.vodGenresCatalog = null;
      await loadStatus();
      if (state.activeTab === 'vod') await loadVod();
    }
    document.getElementById('quickReloadVodBtn').addEventListener('click', runVodReload);
    document.getElementById('vodReloadBtn').addEventListener('click', runVodReload);

    async function runRegenerate(dryRun) {
      const onePerChannel = document.getElementById('regenOnePerChannel').checked;
      const res = await fetchApi('/api/doc/regenerate', {
        method: 'POST',
        body: JSON.stringify({ dryRun, onePerChannel })
      });
      const body = await res.json().catch(() => ({}));
      const out = document.getElementById('regenOutput');
      out.style.display = 'block';
      out.textContent = JSON.stringify(body, null, 2);
      if (!res.ok) {
        toast('Doc regeneration failed: ' + (body.error || res.status), 'bad');
        return;
      }
      toast(
        dryRun
          ? 'Dry-run: ' + fmtNum(body.streamUrls) + ' streams / ' + fmtNum(body.channels) + ' channels'
          : 'Regenerated ' + body.output + ' (' + fmtNum(body.streamUrls) + ' streams)',
        'ok'
      );
      await loadAnalytics();
    }
    document.getElementById('regenDryRunBtn').addEventListener('click', () => runRegenerate(true));
    document.getElementById('regenWriteBtn').addEventListener('click', () => runRegenerate(false));
    document.getElementById('quickRegenDryBtn').addEventListener('click', () => { switchTab('tools'); runRegenerate(true); });

    async function runPruneDead() {
      const res = await fetchApi('/api/sources/prune-dead', { method: 'POST' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) { toast('Prune failed: ' + (body.error || res.status), 'bad'); return; }
      toast('Pruned ' + fmtNum(body.deletedSources) + ' orphaned sources and ' + fmtNum(body.deletedChannels) + ' empty channels', 'ok');
      await loadStatus();
      await loadAnalytics();
      if (state.activeTab === 'sources') await loadSources();
    }
    document.getElementById('quickPruneBtn').addEventListener('click', runPruneDead);
    document.getElementById('toolsPruneBtn').addEventListener('click', runPruneDead);

    document.getElementById('downloadM3uBtn').addEventListener('click', () => {
      const params = new URLSearchParams();
      const genre = document.getElementById('exportGenreSelect').value;
      if (genre) params.set('genre', genre);
      if (document.getElementById('exportOnePerChannel').checked) params.set('onePerChannel', '1');
      window.location.href = '/api/export/m3u' + (params.toString() ? '?' + params.toString() : '');
    });

    // Filters & Pagers
    let chSearchTimer, vodSearchTimer, srcSearchTimer;
    document.getElementById('chGenreSelect').addEventListener('change', () => { state.chPage = 1; loadChannels(); });
    document.getElementById('chSearchInput').addEventListener('input', () => {
      clearTimeout(chSearchTimer);
      chSearchTimer = setTimeout(() => { state.chPage = 1; loadChannels(); }, 220);
    });
    document.getElementById('chPrevBtn').addEventListener('click', () => { if (state.chPage > 1) { state.chPage--; loadChannels(); } });
    document.getElementById('chNextBtn').addEventListener('click', () => { state.chPage++; loadChannels(); });

    document.getElementById('vodGenreSelect').addEventListener('change', () => { state.vodPage = 1; loadVod(); });
    document.getElementById('vodSearchInput').addEventListener('input', () => {
      clearTimeout(vodSearchTimer);
      vodSearchTimer = setTimeout(() => { state.vodPage = 1; loadVod(); }, 220);
    });
    document.getElementById('vodPrevBtn').addEventListener('click', () => { if (state.vodPage > 1) { state.vodPage--; loadVod(); } });
    document.getElementById('vodNextBtn').addEventListener('click', () => { state.vodPage++; loadVod(); });

    for (const id of ['stageSelect', 'sourceTypeSelect', 'originTypeSelect', 'activeOnlyCheck']) {
      document.getElementById(id).addEventListener('change', () => { state.srcPage = 1; loadSources(); });
    }
    document.getElementById('searchInput').addEventListener('input', () => {
      clearTimeout(srcSearchTimer);
      srcSearchTimer = setTimeout(() => { state.srcPage = 1; loadSources(); }, 220);
    });
    document.getElementById('clearSourceFiltersBtn').addEventListener('click', () => {
      jumpToSourcesFilter({});
    });
    document.getElementById('prevPageBtn').addEventListener('click', () => { if (state.srcPage > 1) { state.srcPage--; loadSources(); } });
    document.getElementById('nextPageBtn').addEventListener('click', () => { state.srcPage++; loadSources(); });

    // Keyboard shortcuts: '/' focuses search on active tab, Escape closes modal
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        document.getElementById('seriesModal').classList.remove('open');
      } else if (e.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) {
        const map = { channels: 'chSearchInput', vod: 'vodSearchInput', sources: 'searchInput' };
        const target = map[state.activeTab];
        if (target) {
          e.preventDefault();
          document.getElementById(target).focus();
        }
      }
    });

    async function tick() {
      try {
        const running = await loadStatus();
        if (state.activeTab === 'overview' || state.activeTab === 'tools') await loadAnalytics();
        if (state.activeTab === 'sources') await loadSources();
        setTimeout(tick, running ? 2000 : 10000);
      } catch {
        document.getElementById('progressText').textContent = 'Dashboard connection lost — retrying...';
        setTimeout(tick, 5000);
      }
    }
    tick();
  </script>
</body>
</html>`;
}
