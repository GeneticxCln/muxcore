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
  const serverBaseHttp = escapeHtml(`http://${urlHost}:${config.port}`);
  const manifestHttp = escapeHtml(`http://${urlHost}:${config.port}/manifest.json`);
  const manifestStremio = escapeHtml(`stremio://${urlHost}:${config.port}/manifest.json`);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${addonName} — OLED Command Center</title>
  <style>
    :root {
      color-scheme: dark;
      --bg: #000000;
      --sidebar: #050507;
      --surface: #090a0d;
      --surface-2: #0f1117;
      --surface-hover: #151822;
      --border: #1a1d27;
      --border-strong: #272c3a;
      --text: #f3f5f9;
      --text-soft: #c4cbd9;
      --muted: #788296;
      --ok: #10b981;
      --ok-bright: #34d399;
      --ok-bg: rgba(16, 185, 129, 0.12);
      --ok-border: rgba(16, 185, 129, 0.30);
      --warn: #f59e0b;
      --warn-bright: #fbbf24;
      --warn-bg: rgba(245, 158, 11, 0.12);
      --warn-border: rgba(245, 158, 11, 0.30);
      --bad: #f43f5e;
      --bad-bright: #fb7185;
      --bad-bg: rgba(244, 63, 94, 0.12);
      --bad-border: rgba(244, 63, 94, 0.32);
      --accent: #38bdf8;
      --accent-strong: #0ea5e9;
      --accent-bg: rgba(56, 189, 248, 0.12);
      --accent-border: rgba(56, 189, 248, 0.32);
      --purple: #a78bfa;
      --purple-bg: rgba(167, 139, 250, 0.12);
      --purple-border: rgba(167, 139, 250, 0.30);
      --sidebar-w: 266px;
      --topbar-h: 60px;
      --radius: 12px;
      --radius-sm: 8px;
    }

    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      background: var(--bg);
      color: var(--text);
      font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      font-size: 14px;
      line-height: 1.48;
      min-height: 100vh;
      -webkit-font-smoothing: antialiased;
      font-variant-numeric: tabular-nums;
    }

    ::-webkit-scrollbar { width: 7px; height: 7px; }
    ::-webkit-scrollbar-track { background: #000; }
    ::-webkit-scrollbar-thumb { background: #1d212d; border-radius: 999px; }
    ::-webkit-scrollbar-thumb:hover { background: #2c3345; }

    a { color: var(--accent); text-decoration: none; }
    a:hover { text-decoration: underline; }

    /* ---- APP SHELL ---- */
    .app-shell {
      display: flex;
      min-height: 100vh;
      background: var(--bg);
    }

    /* ---- LEFT SIDEBAR ---- */
    .sidebar {
      position: fixed;
      inset: 0 auto 0 0;
      width: var(--sidebar-w);
      background: var(--sidebar);
      border-right: 1px solid var(--border);
      display: flex;
      flex-direction: column;
      z-index: 60;
      transition: transform 0.2s cubic-bezier(0.22, 1, 0.36, 1);
    }

    .sidebar-brand {
      padding: 16px 16px 14px;
      border-bottom: 1px solid var(--border);
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .brand-row {
      display: flex;
      align-items: center;
      gap: 11px;
    }
    .brand-icon {
      width: 34px;
      height: 34px;
      border-radius: 9px;
      background: linear-gradient(135deg, #0ea5e9 0%, #6366f1 100%);
      display: grid;
      place-items: center;
      font-weight: 800;
      font-size: 0.85rem;
      color: #fff;
      flex-shrink: 0;
      box-shadow: 0 0 20px rgba(14, 165, 233, 0.28);
      letter-spacing: -0.02em;
    }
    .brand-title {
      min-width: 0;
      flex: 1;
    }
    .brand-title h1 {
      margin: 0;
      font-size: 0.94rem;
      font-weight: 700;
      letter-spacing: -0.015em;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      color: var(--text);
    }
    .brand-status {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 0.72rem;
      color: var(--muted);
      margin-top: 2px;
    }
    .pulse-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: var(--ok);
      box-shadow: 0 0 8px var(--ok);
      flex-shrink: 0;
    }
    .pulse-dot.scanning {
      background: var(--accent);
      box-shadow: 0 0 10px var(--accent);
      animation: pulse 1.2s ease-in-out infinite;
    }
    .pulse-dot.warn {
      background: var(--warn);
      box-shadow: 0 0 8px var(--warn);
    }
    @keyframes pulse {
      0%, 100% { opacity: 1; transform: scale(1); }
      50% { opacity: 0.45; transform: scale(0.82); }
    }

    .feature-pills {
      display: flex;
      flex-wrap: wrap;
      gap: 5px;
    }
    .feature-pill {
      font-size: 0.67rem;
      font-weight: 600;
      padding: 2px 7px;
      border-radius: 999px;
      background: var(--surface-2);
      border: 1px solid var(--border);
      color: var(--muted);
      letter-spacing: 0.02em;
    }
    .feature-pill.on {
      color: var(--ok-bright);
      border-color: var(--ok-border);
      background: var(--ok-bg);
    }

    .sidebar-nav {
      flex: 1;
      overflow-y: auto;
      padding: 12px 10px;
      display: flex;
      flex-direction: column;
      gap: 16px;
    }
    .nav-group {
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .nav-group-label {
      padding: 0 10px 5px;
      font-size: 0.67rem;
      font-weight: 700;
      letter-spacing: 0.09em;
      text-transform: uppercase;
      color: #525b6e;
    }
    .nav-item {
      position: relative;
      width: 100%;
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 8px 10px;
      border-radius: var(--radius-sm);
      border: 1px solid transparent;
      background: transparent;
      color: var(--muted);
      font-family: inherit;
      font-size: 0.84rem;
      font-weight: 500;
      cursor: pointer;
      text-align: left;
      transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease;
    }
    .nav-item svg {
      width: 16px;
      height: 16px;
      flex-shrink: 0;
      stroke: currentColor;
      fill: none;
      stroke-width: 1.8;
      stroke-linecap: round;
      stroke-linejoin: round;
      opacity: 0.85;
    }
    .nav-item:hover {
      background: var(--surface-2);
      color: var(--text);
    }
    .nav-item.active {
      background: var(--accent-bg);
      border-color: var(--accent-border);
      color: var(--text);
      font-weight: 600;
    }
    .nav-item.active svg {
      color: var(--accent);
      opacity: 1;
    }
    .nav-item.active::before {
      content: '';
      position: absolute;
      left: -10px;
      top: 7px;
      bottom: 7px;
      width: 3px;
      border-radius: 0 3px 3px 0;
      background: var(--accent);
      box-shadow: 0 0 10px var(--accent);
    }
    .nav-label {
      flex: 1;
      min-width: 0;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .nav-badge {
      font-size: 0.69rem;
      font-weight: 700;
      padding: 1px 7px;
      border-radius: 999px;
      background: var(--surface-2);
      border: 1px solid var(--border);
      color: var(--muted);
    }
    .nav-item.active .nav-badge {
      background: rgba(56, 189, 248, 0.18);
      border-color: rgba(56, 189, 248, 0.35);
      color: var(--accent);
    }
    .nav-badge.alert {
      background: var(--warn-bg);
      border-color: var(--warn-border);
      color: var(--warn-bright);
    }

    .sidebar-footer {
      padding: 12px 12px 14px;
      border-top: 1px solid var(--border);
      background: #030305;
      display: grid;
      gap: 8px;
    }
    .manifest-mini {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 7px;
      padding: 6px 8px;
      font-size: 0.71rem;
      color: var(--muted);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    }
    .sidebar-footer-btns {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 6px;
    }

    .sidebar-backdrop {
      display: none;
      position: fixed;
      inset: 0;
      background: rgba(0, 0, 0, 0.78);
      backdrop-filter: blur(4px);
      z-index: 55;
    }
    .sidebar-backdrop.open { display: block; }

    /* ---- MAIN WORKSPACE ---- */
    .workspace {
      flex: 1;
      min-width: 0;
      margin-left: var(--sidebar-w);
      display: flex;
      flex-direction: column;
      min-height: 100vh;
      background: var(--bg);
    }

    .topbar {
      position: sticky;
      top: 0;
      z-index: 40;
      min-height: var(--topbar-h);
      background: rgba(0, 0, 0, 0.88);
      backdrop-filter: blur(14px);
      border-bottom: 1px solid var(--border);
      padding: 10px 24px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 14px;
      flex-wrap: wrap;
    }
    .topbar-left {
      display: flex;
      align-items: center;
      gap: 12px;
      min-width: 0;
    }
    .menu-btn {
      display: none;
      width: 34px;
      height: 34px;
      border-radius: 8px;
      background: var(--surface);
      border: 1px solid var(--border);
      color: var(--text);
      place-items: center;
      cursor: pointer;
    }
    .page-heading h2 {
      margin: 0;
      font-size: 1.02rem;
      font-weight: 700;
      letter-spacing: -0.015em;
    }
    .page-heading p {
      margin: 1px 0 0;
      font-size: 0.76rem;
      color: var(--muted);
    }
    .topbar-right {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }

    .health-strip {
      display: flex;
      gap: 6px;
      flex-wrap: wrap;
      align-items: center;
    }
    .chip {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 3px 9px;
      border-radius: 999px;
      font-size: 0.72rem;
      font-weight: 600;
      background: var(--surface);
      border: 1px solid var(--border);
      color: var(--muted);
    }
    .chip .dot { width: 6px; height: 6px; border-radius: 50%; background: var(--muted); }
    .chip.ok { color: var(--ok-bright); border-color: var(--ok-border); background: var(--ok-bg); }
    .chip.ok .dot { background: var(--ok-bright); }
    .chip.warn { color: var(--warn-bright); border-color: var(--warn-border); background: var(--warn-bg); }
    .chip.warn .dot { background: var(--warn-bright); }
    .chip.bad { color: var(--bad-bright); border-color: var(--bad-border); background: var(--bad-bg); }
    .chip.bad .dot { background: var(--bad-bright); }

    /* ---- BUTTONS ---- */
    .actions { display: flex; gap: 7px; align-items: center; flex-wrap: wrap; }
    .actions.nowrap { flex-wrap: nowrap; flex-shrink: 0; }
    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      background: var(--accent);
      color: #020810;
      border: 1px solid transparent;
      border-radius: var(--radius-sm);
      padding: 7px 12px;
      font-family: inherit;
      font-weight: 600;
      font-size: 0.8rem;
      text-decoration: none;
      cursor: pointer;
      transition: background 0.14s ease, border-color 0.14s ease, opacity 0.14s ease, transform 0.1s ease;
      white-space: nowrap;
    }
    .btn:hover:not(:disabled) {
      filter: brightness(1.08);
      text-decoration: none;
    }
    .btn:active:not(:disabled) { transform: translateY(0.5px); }
    .btn.secondary {
      background: var(--surface-2);
      color: var(--text-soft);
      border-color: var(--border-strong);
    }
    .btn.secondary:hover:not(:disabled) {
      background: var(--surface-hover);
      color: var(--text);
      border-color: #363e52;
    }
    .btn.danger {
      background: var(--bad-bg);
      color: var(--bad-bright);
      border-color: var(--bad-border);
    }
    .btn.ok {
      background: var(--ok-bg);
      color: var(--ok-bright);
      border-color: var(--ok-border);
    }
    .btn.purple {
      background: var(--purple-bg);
      color: var(--purple);
      border-color: var(--purple-border);
    }
    .btn.sm {
      padding: 4px 9px;
      font-size: 0.74rem;
      border-radius: 6px;
    }
    .btn.full { width: 100%; }
    .btn:disabled { opacity: 0.42; cursor: not-allowed; }

    /* ---- MAIN CONTENT ---- */
    .content {
      width: 100%;
      max-width: 1440px;
      margin: 0 auto;
      padding: 18px 24px 54px;
      display: grid;
      gap: 16px;
    }

    .scan-bar {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 11px 15px;
      display: grid;
      gap: 8px;
    }
    .scan-bar.scanning {
      border-color: var(--accent-border);
      box-shadow: 0 0 24px rgba(56, 189, 248, 0.08);
    }
    .scan-bar-top {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
      font-size: 0.83rem;
    }
    .progress-track {
      height: 5px;
      background: #000;
      border-radius: 999px;
      overflow: hidden;
      border: 1px solid var(--border);
    }
    .progress-fill {
      height: 100%;
      width: 0%;
      background: linear-gradient(90deg, #0ea5e9, #10b981);
      transition: width 0.35s ease;
    }

    .tab-panel { display: none; gap: 16px; min-width: 0; }
    .tab-panel.active { display: grid; }
    .tab-panel > *, .grid-2 > *, .grid-3 > *, .grid-kpi > * { min-width: 0; }

    /* ---- GRIDS & CARDS ---- */
    .grid-kpi { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 11px; }
    @media (max-width: 1220px) {
      .grid-kpi { grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); }
    }
    .grid-2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 400px), 1fr)); gap: 16px; }
    .grid-3 { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 290px), 1fr)); gap: 16px; }

    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 16px 18px;
      min-width: 0;
      overflow: hidden;
    }
    .card-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      margin-bottom: 14px;
      flex-wrap: wrap;
    }
    .card-head > div:first-child {
      flex: 1 1 240px;
      min-width: 0;
    }
    .card h2, .card h3 {
      margin: 0;
      font-size: 0.94rem;
      font-weight: 700;
      letter-spacing: -0.01em;
    }
    .card-sub {
      font-size: 0.77rem;
      color: var(--muted);
      margin-top: 2px;
    }

    .kpi-card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 14px 16px;
      position: relative;
      overflow: hidden;
      transition: border-color 0.15s ease;
    }
    .kpi-card:hover { border-color: var(--border-strong); }
    .kpi-label {
      font-size: 0.69rem;
      color: var(--muted);
      text-transform: uppercase;
      letter-spacing: 0.06em;
      font-weight: 700;
    }
    .kpi-val {
      font-size: 1.6rem;
      font-weight: 800;
      margin-top: 5px;
      letter-spacing: -0.025em;
      line-height: 1.1;
    }
    .kpi-meta {
      font-size: 0.74rem;
      color: var(--muted);
      margin-top: 5px;
    }

    .ok { color: var(--ok-bright); }
    .warn { color: var(--warn-bright); }
    .bad { color: var(--bad-bright); }
    .accent { color: var(--accent); }
    .purple { color: var(--purple); }
    .muted { color: var(--muted); }

    /* ---- INSIGHTS ---- */
    .insight-list { display: grid; gap: 9px; }
    .insight {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
      padding: 11px 14px;
      border-radius: 9px;
      border: 1px solid var(--border);
      background: var(--surface-2);
    }
    .insight.warn { border-color: var(--warn-border); background: rgba(245, 158, 11, 0.06); }
    .insight.critical { border-color: var(--bad-border); background: rgba(244, 63, 94, 0.07); }
    .insight.ok { border-color: var(--ok-border); background: rgba(16, 185, 129, 0.06); }
    .insight-title { font-weight: 600; font-size: 0.85rem; }
    .insight-detail { font-size: 0.77rem; color: var(--muted); margin-top: 2px; }

    /* ---- BAR CHARTS ---- */
    .bar-list { display: grid; gap: 10px; }
    .bar-row { display: grid; gap: 5px; }
    .bar-row.clickable {
      cursor: pointer;
      padding: 5px 7px;
      margin: -5px -7px;
      border-radius: 7px;
      transition: background 0.14s ease;
    }
    .bar-row.clickable:hover { background: var(--surface-2); }
    .bar-meta { display: flex; justify-content: space-between; font-size: 0.78rem; gap: 10px; }
    .bar-track { height: 7px; background: #000; border: 1px solid var(--border); border-radius: 999px; overflow: hidden; }
    .bar-fill { height: 100%; border-radius: 999px; background: var(--accent); transition: width 0.35s ease; }
    .bar-fill.ok { background: var(--ok); }
    .bar-fill.warn { background: var(--warn); }
    .bar-fill.bad { background: var(--bad); }
    .bar-fill.purple { background: var(--purple); }

    /* ---- TABLES & PILLS ---- */
    code {
      background: #000;
      padding: 2px 6px;
      border-radius: 5px;
      font-size: 0.78rem;
      border: 1px solid var(--border);
      color: var(--text-soft);
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    }
    table { width: 100%; border-collapse: collapse; font-size: 0.81rem; }
    th, td {
      text-align: left;
      padding: 9px 10px;
      border-bottom: 1px solid var(--border);
      vertical-align: top;
    }
    th {
      color: var(--muted);
      font-weight: 600;
      font-size: 0.7rem;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      background: #040507;
    }
    tr:last-child td { border-bottom: none; }
    tr:hover td { background: rgba(255, 255, 255, 0.02); }
    .table-wrap { overflow-x: auto; border: 1px solid var(--border); border-radius: 9px; background: #030406; }

    .pill {
      display: inline-flex;
      align-items: center;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 0.7rem;
      font-weight: 700;
      background: var(--surface-2);
      border: 1px solid var(--border);
      color: var(--text-soft);
    }
    .pill.playable, .pill.committed { background: var(--ok-bg); border-color: var(--ok-border); color: var(--ok-bright); }
    .pill.valid_media, .pill.valid_playlist, .pill.degraded_preserved { background: var(--warn-bg); border-color: var(--warn-border); color: var(--warn-bright); }
    .pill.dead, .pill.failed, .pill.interrupted { background: var(--bad-bg); border-color: var(--bad-border); color: var(--bad-bright); }
    .pill.hls, .pill.movie { background: var(--accent-bg); border-color: var(--accent-border); color: var(--accent); }
    .pill.series { background: var(--purple-bg); border-color: var(--purple-border); color: var(--purple); }

    /* ---- FILTERS & INPUTS ---- */
    .filters { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 14px; align-items: center; }
    input[type="search"], input[type="text"], select, textarea {
      background: #000;
      color: var(--text);
      border: 1px solid var(--border-strong);
      border-radius: var(--radius-sm);
      padding: 7px 11px;
      font-family: inherit;
      font-size: 0.83rem;
      outline: none;
      transition: border-color 0.14s ease;
    }
    input[type="search"]:focus, input[type="text"]:focus, select:focus, textarea:focus {
      border-color: var(--accent);
    }
    textarea {
      width: 100%;
      min-height: 92px;
      resize: vertical;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 0.78rem;
    }
    input[type="file"] {
      background: #000;
      color: var(--text-soft);
      border: 1px dashed var(--border-strong);
      border-radius: var(--radius-sm);
      padding: 6px 10px;
      font-size: 0.8rem;
      cursor: pointer;
    }
    input[type="search"] { min-width: 220px; flex: 1; max-width: 400px; }
    .pager {
      display: flex;
      gap: 10px;
      align-items: center;
      justify-content: space-between;
      margin-top: 14px;
      font-size: 0.8rem;
      color: var(--muted);
      flex-wrap: wrap;
    }
    .url-cell {
      max-width: 300px;
      word-break: break-all;
      color: var(--muted);
      font-size: 0.74rem;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    }

    /* ---- LIVE TV CHANNEL CARDS ---- */
    .channel-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(min(100%, 335px), 1fr));
      gap: 12px;
      min-width: 0;
    }
    .channel-card {
      background: var(--surface-2);
      border: 1px solid var(--border);
      border-radius: 11px;
      padding: 14px;
      display: flex;
      flex-direction: column;
      gap: 10px;
      min-width: 0;
      max-width: 100%;
      overflow: hidden;
      transition: border-color 0.15s ease, background 0.15s ease;
    }
    .channel-card:hover {
      border-color: var(--border-strong);
      background: #11141c;
    }
    .channel-card.favorite {
      border-color: rgba(251, 191, 36, 0.36);
      box-shadow: inset 0 1px 0 rgba(251, 191, 36, 0.14);
    }
    .btn.fav-on {
      background: var(--warn-bg);
      color: var(--warn-bright);
      border-color: var(--warn-border);
    }
    .groups-drawer {
      display: none;
      margin-bottom: 14px;
      padding: 12px 14px;
      background: #040507;
      border: 1px solid var(--border-strong);
      border-radius: 10px;
      gap: 10px;
    }
    .groups-drawer.open { display: grid; }
    .groups-pills {
      display: flex;
      flex-wrap: wrap;
      gap: 7px;
      max-height: 210px;
      overflow-y: auto;
    }
    .group-chip {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      padding: 5px 9px;
      border-radius: 8px;
      background: var(--surface-2);
      border: 1px solid var(--border-strong);
      font-size: 0.76rem;
    }
    .group-chip.hidden {
      opacity: 0.65;
      border-color: var(--bad-border);
      background: var(--bad-bg);
    }
    .url-cell-wrap {
      display: flex;
      flex-direction: column;
      gap: 4px;
      min-width: 0;
    }
    .url-inline-actions {
      display: inline-flex;
      gap: 6px;
      align-items: center;
    }
    .link-btn {
      background: none;
      border: none;
      padding: 0;
      color: var(--accent);
      font-size: 0.71rem;
      font-weight: 600;
      cursor: pointer;
      font-family: inherit;
    }
    .link-btn:hover { text-decoration: underline; }
    .channel-top {
      display: grid;
      grid-template-columns: 44px minmax(0, 1fr) auto;
      gap: 11px;
      align-items: start;
      min-width: 0;
    }
    .channel-info {
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 3px;
    }
    .channel-name {
      font-weight: 700;
      font-size: 0.87rem;
      line-height: 1.3;
      color: var(--text);
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
      overflow-wrap: anywhere;
    }
    .channel-sub {
      font-size: 0.74rem;
      color: var(--muted);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .channel-pills {
      margin-top: 3px;
      display: flex;
      gap: 5px;
      flex-wrap: wrap;
    }
    .channel-logo-wrap {
      width: 44px;
      height: 44px;
      border-radius: 9px;
      overflow: hidden;
      flex-shrink: 0;
      background: #000;
      border: 1px solid var(--border-strong);
      display: grid;
      place-items: center;
    }
    .channel-logo {
      width: 100%;
      height: 100%;
      object-fit: contain;
      display: block;
      padding: 3px;
    }
    .channel-logo-ph {
      width: 100%;
      height: 100%;
      display: grid;
      place-items: center;
      font-weight: 800;
      font-size: 0.78rem;
      letter-spacing: 0.02em;
      color: #f3f5f9;
    }
    .epg-box {
      background: #000;
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 8px 10px;
      font-size: 0.75rem;
      display: none;
      gap: 4px;
      min-width: 0;
      overflow-wrap: anywhere;
    }
    .epg-box.open { display: grid; }
    .mirror-list {
      margin-top: auto;
      display: flex;
      flex-direction: column;
      gap: 6px;
      border-top: 1px solid var(--border);
      padding-top: 9px;
      min-width: 0;
      max-height: 210px;
      overflow-y: auto;
    }
    .mirror-row {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      align-items: center;
      gap: 8px;
      font-size: 0.75rem;
      padding: 6px 8px;
      border-radius: 7px;
      background: #040507;
      border: 1px solid #151822;
      min-width: 0;
    }
    .mirror-meta {
      min-width: 0;
      overflow: hidden;
    }
    .mirror-name {
      font-weight: 600;
      color: var(--text-soft);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .mirror-tech {
      color: var(--muted);
      font-size: 0.71rem;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      margin-top: 1px;
    }

    /* ---- VOD POSTER GRID ---- */
    .subtabs { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 12px; }
    .subtab {
      background: #000;
      color: var(--muted);
      border: 1px solid var(--border-strong);
      border-radius: 8px;
      padding: 6px 12px;
      font-family: inherit;
      font-size: 0.8rem;
      font-weight: 600;
      cursor: pointer;
      transition: all 0.14s ease;
    }
    .subtab:hover { color: var(--text); border-color: #363e52; }
    .subtab.active {
      background: var(--accent-bg);
      color: var(--accent);
      border-color: var(--accent-border);
    }

    .vod-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(168px, 1fr)); gap: 12px; }
    .vod-card {
      background: var(--surface-2);
      border: 1px solid var(--border);
      border-radius: 10px;
      overflow: hidden;
      display: flex;
      flex-direction: column;
      transition: transform 0.15s ease, border-color 0.15s ease;
    }
    .vod-card.clickable { cursor: pointer; }
    .vod-card.clickable:hover { transform: translateY(-2px); border-color: var(--accent); }
    .vod-poster { width: 100%; aspect-ratio: 2 / 3; object-fit: cover; background: #000; display: block; }
    .vod-poster-ph {
      width: 100%;
      aspect-ratio: 2 / 3;
      background: radial-gradient(circle at 50% 35%, #121726 0%, #050609 75%, #000 100%);
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 8px;
      color: var(--muted);
      font-size: 0.76rem;
      font-weight: 600;
      padding: 14px;
      text-align: center;
      overflow-wrap: anywhere;
      border-bottom: 1px solid var(--border);
    }
    .vod-body { padding: 9px 10px; display: grid; gap: 4px; }
    .vod-title {
      font-weight: 700;
      font-size: 0.81rem;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }
    .vod-sub { font-size: 0.72rem; color: var(--muted); display: flex; justify-content: space-between; gap: 6px; }

    /* ---- BANNERS, LOGS, MODAL, TOASTS ---- */
    .banner {
      padding: 10px 14px;
      border-radius: 9px;
      background: var(--surface-2);
      border: 1px solid var(--border-strong);
      font-size: 0.82rem;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
      min-width: 0;
    }
    .tunnel-row {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
      flex: 1 1 220px;
    }
    .tunnel-row code {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      min-width: 0;
      max-width: 100%;
    }
    .log-box {
      background: #000;
      border: 1px solid var(--border);
      border-radius: 9px;
      padding: 11px 13px;
      max-height: 360px;
      overflow-y: auto;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 0.76rem;
      display: grid;
      gap: 5px;
    }

    .config-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
      gap: 9px;
    }
    .config-kv {
      background: #000;
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 9px 11px;
    }
    .config-k { font-size: 0.69rem; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); }
    .config-v { font-size: 0.85rem; font-weight: 700; margin-top: 3px; }

    .toast-stack {
      position: fixed;
      right: 18px;
      bottom: 18px;
      z-index: 95;
      display: grid;
      gap: 8px;
      max-width: 390px;
    }
    .toast {
      background: #0b0d12;
      border: 1px solid var(--border-strong);
      border-left: 3px solid var(--accent);
      border-radius: 9px;
      padding: 10px 14px;
      font-size: 0.82rem;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.85);
    }
    .toast.ok { border-left-color: var(--ok); }
    .toast.warn { border-left-color: var(--warn); }
    .toast.bad { border-left-color: var(--bad); }

    .modal-backdrop {
      position: fixed;
      inset: 0;
      background: rgba(0, 0, 0, 0.84);
      backdrop-filter: blur(6px);
      z-index: 85;
      display: none;
      place-items: center;
      padding: 20px;
    }
    .modal-backdrop.open { display: grid; }
    .modal {
      background: var(--surface);
      border: 1px solid var(--border-strong);
      border-radius: 14px;
      max-width: 800px;
      width: 100%;
      max-height: 86vh;
      display: flex;
      flex-direction: column;
      overflow: hidden;
      box-shadow: 0 24px 64px rgba(0, 0, 0, 0.9);
    }
    .modal-head {
      padding: 14px 18px;
      border-bottom: 1px solid var(--border);
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      background: #050507;
    }
    .modal-body { padding: 16px 18px; overflow-y: auto; display: grid; gap: 12px; }

    .mini-bar {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-width: 110px;
    }
    .mini-track {
      width: 52px;
      height: 5px;
      background: #000;
      border: 1px solid var(--border);
      border-radius: 999px;
      overflow: hidden;
    }
    .mini-fill { height: 100%; border-radius: 999px; }

    /* ---- RESPONSIVE ---- */
    @media (max-width: 980px) {
      .sidebar { transform: translateX(-100%); }
      .sidebar.open { transform: translateX(0); }
      .workspace { margin-left: 0; }
      .menu-btn { display: grid; }
      .topbar { padding: 10px 14px; }
      .content { padding: 14px 14px 48px; }
      .grid-2 { grid-template-columns: 1fr; }
    }
  </style>
</head>
<body>
  <div class="app-shell">
    <div class="sidebar-backdrop" id="sidebarBackdrop"></div>

    <!-- FIXED LEFT SIDEBAR -->
    <aside class="sidebar" id="sidebar">
      <div class="sidebar-brand">
        <div class="brand-row">
          <div class="brand-icon">TV</div>
          <div class="brand-title">
            <h1>${addonName}</h1>
            <div class="brand-status">
              <span class="pulse-dot" id="sidebarDot"></span>
              <span id="sidebarStatusText">Connecting...</span>
            </div>
          </div>
        </div>
        <div class="feature-pills" id="featurePills"></div>
      </div>

      <nav class="sidebar-nav" id="sidebarNav" aria-label="Dashboard sections">
        <div class="nav-group">
          <div class="nav-group-label">Monitor</div>
          <button class="nav-item active" data-tab="overview" type="button">
            <svg viewBox="0 0 24 24"><rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/></svg>
            <span class="nav-label">Overview</span>
            <span class="nav-badge" id="badgeInsights">0</span>
          </button>
          <button class="nav-item" data-tab="analytics" type="button">
            <svg viewBox="0 0 24 24"><path d="M3 3v18h18"/><path d="M7 15l4-4 4 3 5-7"/></svg>
            <span class="nav-label">Analytics</span>
          </button>
        </div>

        <div class="nav-group">
          <div class="nav-group-label">Catalogs</div>
          <button class="nav-item" data-tab="channels" type="button">
            <svg viewBox="0 0 24 24"><rect x="2" y="6" width="20" height="14" rx="2"/><path d="M8 2l4 4 4-4"/></svg>
            <span class="nav-label">Live TV</span>
            <span class="nav-badge" id="badgeChannels">0</span>
          </button>
          <button class="nav-item" data-tab="vod" type="button">
            <svg viewBox="0 0 24 24"><rect x="2" y="3" width="20" height="18" rx="2"/><path d="M7 3v18M17 3v18M2 9h5M2 15h5M17 9h5M17 15h5"/></svg>
            <span class="nav-label">Movies &amp; TV Shows</span>
            <span class="nav-badge" id="badgeVod">0</span>
          </button>
        </div>

        <div class="nav-group">
          <div class="nav-group-label">Operations</div>
          <button class="nav-item" data-tab="sources" type="button">
            <svg viewBox="0 0 24 24"><path d="M4 6h16M4 12h16M4 18h10"/><circle cx="19" cy="18" r="2.5"/></svg>
            <span class="nav-label">Sources &amp; Probe Lab</span>
            <span class="nav-badge" id="badgeSources">0</span>
          </button>
          <button class="nav-item" data-tab="providers" type="button">
            <svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="6" rx="1.5"/><rect x="3" y="14" width="18" height="6" rx="1.5"/><path d="M7 7h.01M7 17h.01"/></svg>
            <span class="nav-label">Providers &amp; Telemetry</span>
            <span class="nav-badge" id="badgeProviders">0</span>
          </button>
          <button class="nav-item" data-tab="scans" type="button">
            <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>
            <span class="nav-label">Scans &amp; Expansion</span>
            <span class="nav-badge" id="badgeScans">0</span>
          </button>
        </div>

        <div class="nav-group">
          <div class="nav-group-label">System</div>
          <button class="nav-item" data-tab="tools" type="button">
            <svg viewBox="0 0 24 24"><path d="M14.7 6.3a4 4 0 0 0-5.4 5.4l-5.6 5.6a1.5 1.5 0 0 0 2.1 2.1l5.6-5.6a4 4 0 0 0 5.4-5.4l-2.2 2.2-2.1-2.1 2.2-2.2z"/></svg>
            <span class="nav-label">Tools &amp; Export</span>
          </button>
          <button class="nav-item" data-tab="health" type="button">
            <svg viewBox="0 0 24 24"><path d="M3 12h4l3-7 4 14 3-7h4"/></svg>
            <span class="nav-label">Health &amp; Activity</span>
          </button>
        </div>
      </nav>

      <div class="sidebar-footer">
        <a class="btn full" href="${manifestStremio}">Install in Stremio</a>
        <div class="sidebar-footer-btns">
          <button class="btn secondary sm" id="copyBtn" type="button">Copy Local</button>
          <button class="btn secondary sm" id="copyTunnelBtn" type="button" style="display:none;">Copy Tunnel</button>
        </div>
        <div class="manifest-mini" title="${manifestHttp}"><code id="manifestUrl" style="border:none;padding:0;background:transparent;">${manifestHttp}</code></div>
      </div>
    </aside>

    <!-- MAIN CONTENT WORKSPACE -->
    <div class="workspace">
      <header class="topbar">
        <div class="topbar-left">
          <button class="menu-btn" id="menuBtn" type="button" aria-label="Toggle navigation">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 7h16M4 12h16M4 17h16"/></svg>
          </button>
          <div class="page-heading">
            <h2 id="pageTitle">Overview</h2>
            <p id="pageSubtitle">Surfacing summary, smart insights, and quick operations</p>
          </div>
        </div>

        <div class="topbar-right">
          <div class="health-strip" id="healthStrip"></div>
          <div class="actions">
            <button class="btn secondary sm" id="scanNewBtn" type="button" title="Only probe newly added or unchecked links">Scan New</button>
            <button class="btn secondary sm" id="refreshBtn" type="button">Smart Scan</button>
            <button class="btn secondary sm" id="deepRefreshBtn" type="button">Deep Re-scan</button>
            <button class="btn danger sm" id="abortScanBtn" type="button" style="display:none;">Abort Scan</button>
          </div>
        </div>
      </header>

      <main class="content">
        <div class="scan-bar" id="progressBanner">
          <div class="scan-bar-top">
            <span id="progressText">Loading status...</span>
            <span id="progressEta" class="muted" style="font-size:0.78rem;"></span>
          </div>
          <div class="progress-track"><div class="progress-fill" id="progressFill"></div></div>
        </div>

        <!-- TAB 1: OVERVIEW -->
        <section class="tab-panel active" id="tab-overview">
          <div class="grid-kpi" id="kpiGrid"></div>

          <div class="card">
            <div class="card-head">
              <div>
                <h2>Smart Insights &amp; Recommended Actions</h2>
                <div class="card-sub">Automatically analyzed from SQLite, latest scan, VOD cache, and tunnel health</div>
              </div>
              <div class="actions">
                <button class="btn secondary sm" id="quickReloadVodBtn" type="button">Hot-Reload VOD</button>
                <button class="btn secondary sm" id="quickRegenDryBtn" type="button">Preview doc/tv.txt</button>
                <button class="btn secondary sm" id="quickPruneBtn" type="button">Prune Orphaned</button>
              </div>
            </div>
            <div class="insight-list" id="insightsList">
              <div class="muted" style="font-size:0.83rem;">Analyzing system state...</div>
            </div>
          </div>

          <div class="grid-2">
            <div class="card">
              <div class="card-head">
                <div>
                  <h2>4-Stage Verification Funnel</h2>
                  <div class="card-sub">Stream survival from ingestion through Stage 4 playback check</div>
                </div>
                <button class="btn secondary sm" data-jump-tab="analytics" type="button">Full Analytics</button>
              </div>
              <div class="bar-list" id="overviewFunnelBars"></div>
            </div>

            <div class="card">
              <div class="card-head">
                <div>
                  <h2>Top Failure Reasons</h2>
                  <div class="card-sub">Click any reason to open Sources &amp; Probe Lab filtered to those URLs</div>
                </div>
                <button class="btn secondary sm" data-jump-tab="sources" type="button">Open Probe Lab</button>
              </div>
              <div class="bar-list" id="overviewErrorBars"></div>
            </div>
          </div>
        </section>

        <!-- TAB 2: ANALYTICS -->
        <section class="tab-panel" id="tab-analytics">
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
                  <div class="card-sub">Click any bar to inspect and live-probe failing streams</div>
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
              <div class="card-head">
                <div>
                  <h2>Top Live TV Genres</h2>
                  <div class="card-sub">Click a genre to open Live TV</div>
                </div>
              </div>
              <div class="bar-list" id="genreBars"></div>
            </div>
          </div>

          <div class="grid-2">
            <div class="card">
              <div class="card-head">
                <div>
                  <h2>Top VOD Movie Genres</h2>
                  <div class="card-sub">Distribution across surfaced non-adult movies</div>
                </div>
              </div>
              <div class="bar-list" id="vodMovieGenreBars"></div>
            </div>
            <div class="card">
              <div class="card-head">
                <div>
                  <h2>Top VOD TV Show Genres</h2>
                  <div class="card-sub">Distribution across surfaced non-adult series</div>
                </div>
              </div>
              <div class="bar-list" id="vodSeriesGenreBars"></div>
            </div>
          </div>
        </section>

        <!-- TAB 3: LIVE TV CHANNELS -->
        <section class="tab-panel" id="tab-channels">
          <div class="card">
            <div class="card-head">
              <div>
                <h2>Live TV Channel Explorer</h2>
                <div class="card-sub">Grouped channels surfaced to Stremio with favorites pinning, group hiding, Live EPG, and mirror controls</div>
              </div>
              <div class="actions">
                <button class="btn secondary sm" id="toggleGroupsPanelBtn" type="button">Manage Groups</button>
                <a class="btn secondary sm" href="/api/export/m3u" target="_blank" rel="noopener">Download Active M3U</a>
              </div>
            </div>
            <div id="groupsManagerPanel" class="groups-drawer">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
                <strong style="font-size:0.82rem;">Hide or Restore Live TV Groups in Stremio</strong>
                <span class="muted" style="font-size:0.74rem;">Hidden groups are excluded from Stremio Live TV immediately</span>
              </div>
              <div id="groupsPillsList" class="groups-pills"></div>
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

        <!-- TAB 4: VOD EXPLORER -->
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
              <input id="vodSearchInput" type="search" placeholder="Search title, genre, year, director, or cast... (press /)" />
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

        <!-- TAB 5: SOURCES & PROBE LAB -->
        <section class="tab-panel" id="tab-sources">
          <div class="card">
            <div class="card-head">
              <div>
                <h2>Sources &amp; Live Probe Lab</h2>
                <div class="card-sub">Inspect every ingested URL, run live 4-stage verification, or toggle Stremio visibility</div>
              </div>
              <button class="btn secondary sm" id="clearSourceFiltersBtn" type="button">Reset Filters</button>
            </div>
            <div class="filters">
              <input id="searchInput" type="search" placeholder="Search name, group, URL, or error... (press /)" />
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
              <label style="font-size:0.81rem;color:var(--muted);display:inline-flex;align-items:center;gap:6px;cursor:pointer;">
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

        <!-- TAB 6: PROVIDERS & TELEMETRY -->
        <section class="tab-panel" id="tab-providers">
          <div class="grid-2">
            <div class="card">
              <div class="card-head">
                <div>
                  <h2>VOD Portals — Speed &amp; Connection Capacity</h2>
                  <div class="card-sub">Measured throughput, active/max connections, status, and expiry from the latest VOD import</div>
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

            <div class="card">
              <div class="card-head">
                <div>
                  <h2>Providers by Active Channels</h2>
                  <div class="card-sub">Active Live TV channels and stream count per upstream host</div>
                </div>
              </div>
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
          </div>

          <div class="card">
            <div class="card-head">
              <div>
                <h2>Host Telemetry (Top 30)</h2>
                <div class="card-sub">Cumulative request reliability, timeouts, rate limits, and latency</div>
              </div>
            </div>
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Hostname</th><th>Reqs</th><th>Success</th><th>Timeouts</th>
                    <th>429/503</th><th>Resets</th><th>SSRF</th><th>Latency</th>
                  </tr>
                </thead>
                <tbody id="hostsBody"></tbody>
              </table>
            </div>
          </div>
        </section>

        <!-- TAB 7: SCANS & EXPANSION -->
        <section class="tab-panel" id="tab-scans">
          <div class="card">
            <div class="card-head">
              <div>
                <h2>Recent Scans &amp; Telemetry</h2>
                <div class="card-sub">Historical scan outcomes, throughput, and event-loop p99 latency</div>
              </div>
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
              <div>
                <h2>Expansion Diagnostics (Latest Scan)</h2>
                <div class="card-sub">Remote playlist expansion budgets, caps, and truncation metrics</div>
              </div>
            </div>
            <div id="expansionWarning" class="banner" style="display:none;margin-bottom:12px;border-color:var(--warn-border);color:var(--warn-bright);"></div>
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
            <div id="expansionSummary" style="margin-top:10px;color:var(--muted);font-size:0.8rem;"></div>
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
        </section>

        <!-- TAB 8: TOOLS & EXPORT -->
        <section class="tab-panel" id="tab-tools">
          <div class="card">
            <div class="card-head">
              <div>
                <h2>Scan Doc &amp; Generate Working Links Doc</h2>
                <div class="card-sub">Drop or pick any doc with raw links (.m3u, .m3u8, .txt, .md, .csv, .docx) — verifies every link through Stage 4 and writes a brand-new clean doc into <code>doc/working/</code></div>
              </div>
              <span class="chip ok"><span class="dot"></span>Auto-saves per doc on scan</span>
            </div>

            <div class="subtabs" id="docCleanModeTabs">
              <button class="subtab active" data-clean-mode="existing" type="button">Pick File in doc/</button>
              <button class="subtab" data-clean-mode="upload" type="button">Upload File</button>
              <button class="subtab" data-clean-mode="paste" type="button">Paste Links</button>
            </div>

            <div id="cleanModeExisting" class="filters">
              <select id="cleanDocFileSelect" style="min-width:260px;"><option value="">Select a file in doc/...</option></select>
            </div>

            <div id="cleanModeUpload" class="filters" style="display:none;">
              <input id="cleanUploadInput" type="file" accept=".m3u,.m3u8,.txt,.md,.csv,.docx" />
              <label style="font-size:0.81rem;color:var(--muted);display:inline-flex;align-items:center;gap:6px;cursor:pointer;">
                <input id="cleanSaveToDoc" type="checkbox" /> Also save uploaded file into <code>doc/</code>
              </label>
            </div>

            <div id="cleanModePaste" style="display:none;margin-bottom:12px;">
              <div class="filters" style="margin-bottom:8px;">
                <input id="cleanPasteName" type="text" value="custom-links.txt" placeholder="Output base name (e.g. sports-links.txt)" style="max-width:260px;" />
              </div>
              <textarea id="cleanPasteText" placeholder="Paste raw URLs, M3U content, or 'Channel Name | https://...' lines here..."></textarea>
            </div>

            <div class="filters">
              <select id="cleanFormatSelect">
                <option value="m3u">Output: Clean M3U Playlist (.m3u)</option>
                <option value="txt">Output: Clean Pipe Text (.txt)</option>
              </select>
              <label style="font-size:0.81rem;color:var(--muted);display:inline-flex;align-items:center;gap:6px;cursor:pointer;">
                <input id="cleanOnePerChannel" type="checkbox" /> Keep only best working stream per channel
              </label>
              <button class="btn" id="runDocCleanBtn" type="button">Scan &amp; Generate Working Doc</button>
            </div>

            <div id="docCleanStatusBox" class="scan-bar" style="display:none;margin-bottom:14px;">
              <div class="scan-bar-top">
                <span id="docCleanStatusText">Ready</span>
                <span id="docCleanStatusMeta" class="muted" style="font-size:0.78rem;"></span>
              </div>
              <div class="progress-track"><div class="progress-fill" id="docCleanProgressFill"></div></div>
            </div>

            <div>
              <h3 style="margin:0 0 8px;font-size:0.85rem;color:var(--text-soft);">Generated Working Docs (<code>doc/working/</code>)</h3>
              <div id="workingDocsBox"></div>
            </div>
          </div>

          <div class="grid-2">
            <div class="card">
              <div class="card-head">
                <div>
                  <h2>Regenerate Flattened doc/tv.txt</h2>
                  <div class="card-sub">Rebuild doc/tv.txt from the latest committed scan's active playable streams (auto-backs up previous file)</div>
                </div>
              </div>
              <div class="filters">
                <label style="font-size:0.82rem;display:inline-flex;align-items:center;gap:6px;cursor:pointer;">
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
                  <div class="card-sub">Download currently active Live TV streams directly as a clean .m3u playlist</div>
                </div>
              </div>
              <div class="filters">
                <select id="exportGenreSelect"><option value="">All Live TV genres</option></select>
                <label style="font-size:0.82rem;display:inline-flex;align-items:center;gap:6px;cursor:pointer;">
                  <input id="exportOnePerChannel" type="checkbox" /> One stream per channel
                </label>
              </div>
              <div class="actions">
                <button class="btn" id="downloadM3uBtn" type="button">Download .m3u</button>
              </div>
            </div>
          </div>

          <div class="card">
            <div class="card-head">
              <div>
                <h2>Connect IPTVnator &amp; Xtream Codes Players</h2>
                <div class="card-sub">Use your built-in local Xtream Codes API to load ALL verified Live TV channels, Movies, TV Shows, EPG, and auto-failover streams in IPTVnator, TiviMate, or Kodi</div>
              </div>
              <span class="chip ok"><span class="dot"></span>Loopback Xtream API Ready</span>
            </div>
            <div class="config-grid">
              <div class="config-kv">
                <div class="config-k">Server URL (Xtream Codes)</div>
                <div class="config-v" style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
                  <code id="xtreamServerUrl">${serverBaseHttp}</code>
                  <button class="btn secondary sm" data-copy-url="${serverBaseHttp}" type="button">Copy</button>
                </div>
              </div>
              <div class="config-kv">
                <div class="config-k">Username / Password</div>
                <div class="config-v"><code>local</code> / <code>local</code> <span class="muted" style="font-size:0.72rem;font-weight:400;">(or ADMIN_TOKEN)</span></div>
              </div>
              <div class="config-kv">
                <div class="config-k">Live TV M3U URL</div>
                <div class="config-v" style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
                  <code style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${serverBaseHttp}/api/export/m3u?onePerChannel=1</code>
                  <button class="btn secondary sm" data-copy-url="${serverBaseHttp}/api/export/m3u?onePerChannel=1" type="button">Copy</button>
                </div>
              </div>
              <div class="config-kv">
                <div class="config-k">Native Kodi 20/21 Add-on</div>
                <div class="config-v" style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
                  <code>plugin.video.doc.iptv.zip</code>
                  <a class="btn ok sm" href="/api/kodi-addon.zip">Download .zip</a>
                </div>
              </div>
            </div>
          </div>

          <div class="card">
            <div class="card-head">
              <div>
                <h2>doc/ Files &amp; Database Maintenance</h2>
                <div class="card-sub">Local source files, backups, VOD cache hot-reload, and dead row pruning</div>
              </div>
              <div class="actions">
                <button class="btn secondary sm" id="toolsReloadVodBtn" type="button">Hot-Reload VOD</button>
                <button class="btn danger sm" id="toolsPruneBtn" type="button">Prune Orphaned Dead</button>
              </div>
            </div>
            <div id="docFilesBox"></div>
          </div>
        </section>

        <!-- TAB 9: HEALTH & ACTIVITY -->
        <section class="tab-panel" id="tab-health">
          <div class="grid-2">
            <div class="card">
              <div class="card-head">
                <div>
                  <h2>System Health &amp; Public Tunnel</h2>
                  <div class="card-sub">Live checks from data/health.json, tunnel status, and latest VOD refresh</div>
                </div>
              </div>
              <div id="systemHealthBox" class="bar-list"></div>
            </div>

            <div class="card">
              <div class="card-head">
                <div>
                  <h2>Active Runtime Configuration</h2>
                  <div class="card-sub">Live addon flags and quality guardrails currently in effect</div>
                </div>
              </div>
              <div id="runtimeConfigGrid" class="config-grid"></div>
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
    </div>
  </div>

  <!-- Series Episode Modal -->
  <div class="modal-backdrop" id="seriesModal">
    <div class="modal">
      <div class="modal-head">
        <div>
          <strong id="seriesModalTitle">Series Details</strong>
          <div id="seriesModalSub" class="muted" style="font-size:0.76rem;margin-top:2px;"></div>
        </div>
        <button class="btn secondary sm" id="closeSeriesModalBtn" type="button">Close</button>
      </div>
      <div class="modal-body" id="seriesModalBody">Loading episodes...</div>
    </div>
  </div>

  <div class="toast-stack" id="toastStack"></div>

  <script>
    const TAB_META = {
      overview:  { title: 'Overview', subtitle: 'Surfacing summary, smart insights, and quick operations' },
      analytics: { title: 'Analytics', subtitle: 'Verification funnel, failure breakdown, codecs, quality & genre charts' },
      channels:  { title: 'Live TV', subtitle: 'Grouped Stremio channels with Live EPG lookup and mirror probing' },
      vod:       { title: 'Movies & TV Shows', subtitle: 'Fast-indexed Xtream VOD movies, series, and NSFW catalog browser' },
      sources:   { title: 'Sources & Probe Lab', subtitle: 'Inspect every ingested URL, run live 4-stage probes, and toggle visibility' },
      providers: { title: 'Providers & Telemetry', subtitle: 'VOD portal speed/connection limits, Live TV providers, and host reliability' },
      scans:     { title: 'Scans & Expansion', subtitle: 'Recent scan history and remote M3U playlist expansion diagnostics' },
      tools:     { title: 'Tools & Export', subtitle: 'Regenerate doc/tv.txt, export clean M3U playlists, and maintain SQLite' },
      health:    { title: 'Health & Activity', subtitle: 'Service health checks, public tunnel URL, runtime config, and activity log' }
    };

    const state = {
      activeTab: 'overview',
      adminToken: '',
      statusData: null,
      analyticsData: null,
      srcPage: 1,
      srcPageSize: 25,
      srcErrorFilter: '',
      chPage: 1,
      chPageSize: 24,
      chGenresLoaded: false,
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

    function fmtTime(iso) {
      if (!iso) return '';
      try {
        const d = new Date(iso);
        if (Number.isNaN(d.getTime())) return String(iso).slice(11, 16);
        return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      } catch {
        return '';
      }
    }

    function cleanDisplayName(raw) {
      let s = String(raw || '').trim();
      // Strip decorative framing like "###### Rabiaa TV ######" or "-- BLUE 8K --"
      const stripped = s
        .replace(/^[#=*_\\-•·|~<>►▶▷\\s]{2,}/u, '')
        .replace(/[#=*_\\-•·|~<>◄◀◁\\s]{2,}$/u, '')
        .trim();
      return stripped || s || 'Unnamed Channel';
    }

    function isDecorativeDivider(raw) {
      return /^[#=*_\\-]{3,}.*[#=*_\\-]{3,}$/.test(String(raw || '').trim());
    }

    const AVATAR_GRADIENTS = [
      'linear-gradient(135deg, #0369a1, #1e3a8a)',
      'linear-gradient(135deg, #0f766e, #115e59)',
      'linear-gradient(135deg, #6d28d9, #312e81)',
      'linear-gradient(135deg, #be123c, #7f1d1d)',
      'linear-gradient(135deg, #b45309, #78350f)',
      'linear-gradient(135deg, #1d4ed8, #312e81)',
      'linear-gradient(135deg, #047857, #064e3b)',
      'linear-gradient(135deg, #4338ca, #1e1b4b)'
    ];

    function avatarStyle(seed) {
      let h = 0;
      const str = String(seed || '');
      for (let i = 0; i < str.length; i++) h = ((h << 5) - h + str.charCodeAt(i)) | 0;
      return AVATAR_GRADIENTS[Math.abs(h) % AVATAR_GRADIENTS.length];
    }

    function makeChannelInitials(raw) {
      const cleaned = cleanDisplayName(raw)
        .replace(/^\\d{1,2}:\\d{2}\\s*[-–|:]\\s*/, '')
        .replace(/^[^\\p{L}\\p{N}]+/u, '');
      const words = cleaned.split(/[\\s\\-_|:/.]+/).filter((w) => /[\\p{L}\\p{N}]/u.test(w));
      if (words.length >= 2) {
        return (words[0][0] + words[1][0]).toUpperCase();
      }
      const alnum = cleaned.replace(/[^\\p{L}\\p{N}]/gu, '');
      return (alnum.slice(0, 2) || 'TV').toUpperCase();
    }

    function fallbackLogo(img) {
      const initials = img.dataset.initials || 'TV';
      const bg = img.dataset.bg || AVATAR_GRADIENTS[0];
      const ph = document.createElement('div');
      ph.className = 'channel-logo-ph';
      ph.style.background = bg;
      ph.textContent = initials;
      img.replaceWith(ph);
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

    function closeMobileSidebar() {
      document.getElementById('sidebar').classList.remove('open');
      document.getElementById('sidebarBackdrop').classList.remove('open');
    }

    document.getElementById('menuBtn').addEventListener('click', () => {
      document.getElementById('sidebar').classList.toggle('open');
      document.getElementById('sidebarBackdrop').classList.toggle('open');
    });
    document.getElementById('sidebarBackdrop').addEventListener('click', closeMobileSidebar);

    function switchTab(tab) {
      if (!TAB_META[tab]) tab = 'overview';
      state.activeTab = tab;
      const meta = TAB_META[tab];
      document.getElementById('pageTitle').textContent = meta.title;
      document.getElementById('pageSubtitle').textContent = meta.subtitle;
      document.querySelectorAll('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
      document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === 'tab-' + tab));
      closeMobileSidebar();
      if (tab === 'channels') loadChannels();
      if (tab === 'vod') loadVod();
      if (tab === 'sources') loadSources();
      if (tab === 'overview' || tab === 'analytics' || tab === 'tools' || tab === 'health') loadAnalytics();
    }

    document.getElementById('sidebarNav').addEventListener('click', (e) => {
      const btn = e.target.closest('.nav-item[data-tab]');
      if (btn) switchTab(btn.dataset.tab);
    });

    document.body.addEventListener('click', (e) => {
      const jump = e.target.closest('button[data-jump-tab]');
      if (jump) switchTab(jump.dataset.jumpTab);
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
      const cfg = data.config || {};

      // Buttons & scan progress bar
      const running = Boolean(p.running);
      document.getElementById('scanNewBtn').disabled = running;
      document.getElementById('refreshBtn').disabled = running;
      document.getElementById('deepRefreshBtn').disabled = running;
      document.getElementById('abortScanBtn').style.display = running ? '' : 'none';
      document.getElementById('progressBanner').classList.toggle('scanning', running);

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
        etaText = fmtNum(surf.totalItems || 0) + ' items across ' + (surf.catalogCount || 1) + ' Stremio catalog(s)';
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

      // Sidebar status & active feature pills
      const dot = document.getElementById('sidebarDot');
      dot.className = 'pulse-dot' + (running ? ' scanning' : data.health?.overall === 'down' ? ' warn' : '');
      document.getElementById('sidebarStatusText').textContent = running
        ? 'Scanning (' + pct + '%)'
        : data.health?.overall === 'down'
          ? 'Degraded health'
          : 'Online • ' + fmtNum(surf.totalItems || 0) + ' items';

      const pills = [
        [cfg.minLiveHeight > 0 ? cfg.minLiveHeight + 'p+' : 'Any Res', cfg.minLiveHeight > 0],
        ['HLS Pref', Boolean(cfg.xtreamPreferHls)],
        ['Relay', Boolean(cfg.enableStreamRelay)],
        ['EPG', Boolean(cfg.enableEpg)]
      ];
      document.getElementById('featurePills').innerHTML = pills.map(([lbl, on]) =>
        '<span class="feature-pill' + (on ? ' on' : '') + '">' + esc(lbl) + '</span>'
      ).join('');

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
        healthChips.push('<span class="chip ok"><span class="dot"></span>' + fmtNum(v.portals) + ' VOD portals</span>');
      }
      document.getElementById('healthStrip').innerHTML = healthChips.join('');

      // Sidebar badges
      const actionableInsights = (data.insights || []).filter((i) => i.severity !== 'ok').length;
      const insBadge = document.getElementById('badgeInsights');
      insBadge.textContent = String(actionableInsights);
      insBadge.classList.toggle('alert', actionableInsights > 0);
      document.getElementById('badgeChannels').textContent = fmtNum(c.active_channels || 0);
      document.getElementById('badgeVod').textContent = fmtNum((v.movies || 0) + (v.series || 0));
      document.getElementById('badgeSources').textContent = fmtNum(c.total_sources || 0);
      document.getElementById('badgeProviders').textContent = fmtNum((data.providerBreakdown || []).length);
      document.getElementById('badgeScans').textContent = fmtNum((data.recentScans || []).length);

      // KPI Grid
      const kpis = [
        ['Total Surfaced', fmtNum(surf.totalItems || 0), (surf.catalogCount || 1) + ' Stremio catalogs', 'accent'],
        ['Live TV Channels', fmtNum(c.active_channels || 0), fmtNum(c.active_sources || 0) + ' active streams', 'ok'],
        ['Movies (VOD)', fmtNum((v.movies || 0) - (v.adultMovies || 0)), fmtNum(v.adultMovies || 0) + ' NSFW movies', 'accent'],
        ['TV Shows (VOD)', fmtNum((v.series || 0) - (v.adultSeries || 0)), fmtNum(v.adultSeries || 0) + ' NSFW shows', 'purple'],
        ['Stage 4 Playable', fmtNum(c.playable_sources || 0), fmtNum(c.valid_media_sources || 0) + ' valid_media', 'ok'],
        ['Dead Sources', fmtNum(c.dead_sources || 0), fmtNum(c.iptv_playlists || 0) + ' IPTV playlists', 'bad'],
        ['Active Providers', fmtNum((data.providerBreakdown || []).length), fmtNum((v.portalTelemetry || []).length) + ' fast VOD portals', '']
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
        : '<div class="muted" style="font-size:0.83rem;">No alerts — everything looks healthy.</div>';

      // Runtime config grid (Health tab)
      const cfgItems = [
        ['Grouping Mode', cfg.groupingMode || '-'],
        ['Min Serve Stage', cfg.minServeStage || '-'],
        ['Min Live Height', cfg.minLiveHeight > 0 ? cfg.minLiveHeight + 'p' : 'Disabled'],
        ['Require Video', cfg.requireVideoStream ? 'Enabled' : 'Disabled'],
        ['Xtream Prefer HLS', cfg.xtreamPreferHls ? 'Enabled' : 'Disabled'],
        ['Stream Relay', cfg.enableStreamRelay ? 'Enabled' : 'Disabled'],
        ['Live EPG', cfg.enableEpg ? 'Enabled' : 'Disabled'],
        ['VOD Min Speed', cfg.vodMinSpeedKbps > 0 ? cfg.vodMinSpeedKbps + ' KB/s' : 'Disabled'],
        ['HTTP Concurrency', (cfg.httpConcurrency ?? '-') + ' (per host: ' + (cfg.httpPerHost ?? '-') + ')'],
        ['Stage 4 Concurrency', (cfg.playbackConcurrency ?? '-') + ' (per host: ' + (cfg.playbackPerHost ?? '-') + ')'],
        ['Expand Remote M3U', cfg.expandRemoteM3u ? 'Enabled' : 'Disabled'],
        ['Auto Working Docs', cfg.autoGenerateWorkingDocs ? 'Enabled' : 'Disabled'],
        ['Auto Regen doc/tv.txt', cfg.autoRegenerateDoc ? 'Enabled' : 'Disabled'],
        ['Removed Policy', cfg.removedFromDocPolicy || '-']
      ];
      document.getElementById('runtimeConfigGrid').innerHTML = cfgItems.map(([k, val]) =>
        '<div class="config-kv"><div class="config-k">' + esc(k) + '</div><div class="config-v">' + esc(val) + '</div></div>'
      ).join('');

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

      // Expansion Diagnostics (preserving exact required IDs)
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
      document.getElementById('vodPortalsBody').innerHTML = (v.portalTelemetry || []).map((vp) => {
        const speedText = vp.kbPerSec != null
          ? (vp.kbPerSec >= 1024 ? (vp.kbPerSec / 1024).toFixed(1) + ' MB/s' : vp.kbPerSec + ' KB/s')
          : '-';
        const speedCls = vp.kbPerSec >= 1024 ? 'ok' : vp.kbPerSec >= 350 ? 'accent' : 'warn';
        const connWarn = vp.maxConnections != null && vp.activeCons != null && vp.activeCons >= vp.maxConnections;
        return '<tr>' +
          '<td><code>' + esc(vp.host) + '</code></td>' +
          '<td class="' + speedCls + '" style="white-space:nowrap;"><strong>' + esc(speedText) + '</strong></td>' +
          '<td class="' + (connWarn ? 'warn' : '') + '" style="white-space:nowrap;">' + (vp.maxConnections != null ? esc((vp.activeCons ?? 0) + ' / ' + vp.maxConnections) : '-') + '</td>' +
          '<td style="white-space:nowrap;"><span class="pill ' + (String(vp.status || '').toLowerCase() === 'active' ? 'playable' : '') + '">' + esc(vp.status || '-') + '</span></td>' +
          '<td class="muted" style="white-space:nowrap;">' + esc(vp.expDate ? vp.expDate.slice(0, 10) : '-') + '</td>' +
        '</tr>';
      }).join('') || '<tr><td colspan="5" class="muted">No VOD portal telemetry yet — run npm run import:vod</td></tr>';

      // Providers by Active Channels
      document.getElementById('providersBody').innerHTML = (data.providerBreakdown || []).map((pr) =>
        '<tr>' +
          '<td><code>' + esc(pr.hostname) + '</code></td>' +
          '<td><strong>' + esc(pr.activeChannels) + '</strong></td>' +
          '<td class="muted">' + esc(pr.activeStreams) + '</td>' +
        '</tr>'
      ).join('') || '<tr><td colspan="3" class="muted">No active providers</td></tr>';

      // Host Telemetry
      document.getElementById('hostsBody').innerHTML = (data.hostStats || []).map((h) => {
        const rate = h.total_requests > 0 ? Math.round((h.success_count / h.total_requests) * 100) : 0;
        const rateCls = rate >= 80 ? 'ok' : rate >= 40 ? 'warn' : 'bad';
        const barColor = rate >= 80 ? 'var(--ok)' : rate >= 40 ? 'var(--warn)' : 'var(--bad)';
        return '<tr>' +
          '<td><code>' + esc(h.hostname) + '</code></td>' +
          '<td>' + esc(h.total_requests) + '</td>' +
          '<td><div class="mini-bar"><div class="mini-track"><div class="mini-fill" style="width:' + rate + '%;background:' + barColor + ';"></div></div><span class="' + rateCls + '">' + rate + '%</span></div></td>' +
          '<td>' + esc(h.timeouts) + '</td>' +
          '<td>' + esc(h.rate_limited_429) + '</td>' +
          '<td>' + esc(h.conn_resets) + '</td>' +
          '<td>' + esc(h.ssrf_blocked) + '</td>' +
          '<td class="muted">' + (h.avg_latency_ms != null ? esc(h.avg_latency_ms) + 'ms' : '-') + '</td>' +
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
      if (!el) return;
      if (!rows || rows.length === 0) {
        el.innerHTML = '<div class="muted" style="font-size:0.81rem;">' + esc(emptyText) + '</div>';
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

      const funnelRows = [
        { label: 'Total Ingested Sources', value: c.total_sources || 0, rightLabel: fmtNum(c.total_sources || 0) + ' (100%)', color: '' },
        { label: 'Stage 1+ Reachable / Playlists', value: (c.reachable_sources || 0) + (c.valid_playlist_sources || 0) + (c.valid_media_sources || 0) + (c.playable_sources || 0), rightLabel: fmtNum((c.reachable_sources || 0) + (c.valid_playlist_sources || 0) + (c.valid_media_sources || 0) + (c.playable_sources || 0)), color: '' },
        { label: 'Stage 3+ Valid Media', value: (c.valid_media_sources || 0) + (c.playable_sources || 0), rightLabel: fmtNum((c.valid_media_sources || 0) + (c.playable_sources || 0)), color: 'warn' },
        { label: 'Stage 4 Playable Verified', value: c.playable_sources || 0, rightLabel: fmtNum(c.playable_sources || 0) + ' (' + Math.round(((c.playable_sources || 0) / total) * 100) + '%)', color: 'ok' },
        { label: 'Active in Stremio', value: c.active_sources || 0, rightLabel: fmtNum(c.active_sources || 0) + ' streams / ' + fmtNum(c.active_channels || 0) + ' channels', color: 'ok' }
      ];
      renderBarList('overviewFunnelBars', funnelRows);
      renderBarList('funnelBars', funnelRows);

      const errorRows = (data.topErrors || []).map((e) => ({
        label: '[' + e.stage + '] ' + e.error,
        value: e.count,
        rightLabel: fmtNum(e.count),
        color: e.stage === 'valid_media' ? 'warn' : 'bad'
      }));
      renderBarList('overviewErrorBars', errorRows.slice(0, 6), { clickable: true, emptyText: 'No failing sources in doc/' });
      renderBarList('errorBars', errorRows, { clickable: true, emptyText: 'No failing sources in doc/' });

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

      renderBarList('vodMovieGenreBars', (data.vodTopMovieGenres || []).slice(0, 10).map((g) => ({
        label: g.genre,
        value: g.count,
        color: ''
      })), { emptyText: 'No VOD movies imported yet' });

      renderBarList('vodSeriesGenreBars', (data.vodTopSeriesGenres || []).slice(0, 10).map((g) => ({
        label: g.genre,
        value: g.count,
        color: 'purple'
      })), { emptyText: 'No VOD TV shows imported yet' });

      // Export genre dropdown
      const exportSel = document.getElementById('exportGenreSelect');
      const prevExport = exportSel.value;
      const allTvGenres = data.liveGenres || [];
      exportSel.innerHTML = '<option value="">All Live TV genres (' + allTvGenres.length + ')</option>' +
        allTvGenres.map((g) => '<option value="' + esc(g) + '">' + esc(g) + '</option>').join('');
      if (prevExport && allTvGenres.includes(prevExport)) exportSel.value = prevExport;

      // System health & tunnel box
      const healthRows = [];
      if (data.tunnel?.manifestUrl) {
        healthRows.push('<div class="banner"><div class="tunnel-row"><strong>Public Tunnel:</strong><code title="' + esc(data.tunnel.maskedUrl) + '">' + esc(data.tunnel.maskedUrl) + '</code></div><button class="btn secondary sm" id="toolsCopyTunnelBtn" type="button" style="flex-shrink:0;">Copy Full URL</button></div>');
      } else {
        healthRows.push('<div class="banner"><span class="muted">No public tunnel URL found in data/tunnel-manifest-url.txt</span></div>');
      }
      if (data.health) {
        healthRows.push('<div class="muted" style="font-size:0.76rem;">Last health check: ' + esc(data.health.checkedAt || '-') + ' (overall: ' + esc(data.health.overall || '-') + ')</div>');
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

      // doc/ files box + doc cleaner selector + generated working docs
      const files = data.docFiles || [];
      const cleanSel = document.getElementById('cleanDocFileSelect');
      if (cleanSel) {
        const prevClean = cleanSel.value;
        cleanSel.innerHTML = '<option value="">Select a file in doc/ (' + files.length + ' available)...</option>' +
          files.map((f) => '<option value="' + esc(f.name) + '">' + esc(f.name) + ' (' + fmtBytes(f.size) + ')</option>').join('');
        if (prevClean && files.some((f) => f.name === prevClean)) cleanSel.value = prevClean;
      }
      renderWorkingDocsUI(data.workingDocs || [], data.docCleanJob || null);

      document.getElementById('docFilesBox').innerHTML =
        '<div class="muted" style="font-size:0.79rem;margin-bottom:10px;">Backups in data/backups/: <strong style="color:var(--text);">' + fmtNum(data.backupCount || 0) +
        '</strong> • Prunable orphaned rows: <strong style="color:var(--text);">' + fmtNum(data.healthFlags?.prunableInactive || 0) + '</strong></div>' +
        '<div class="table-wrap"><table><thead><tr><th>File in doc/</th><th>Size</th><th>Modified</th></tr></thead><tbody>' +
        (files.length
          ? files.map((f) => '<tr><td><code>' + esc(f.name) + '</code></td><td>' + fmtBytes(f.size) + '</td><td class="muted">' + esc((f.mtime || '').slice(0, 19).replace('T', ' ')) + '</td></tr>').join('')
          : '<tr><td colspan="3" class="muted">No playlist files found in doc/</td></tr>') +
        '</tbody></table></div>';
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
        const lbl = String(act.label || '').toLowerCase();
        if (lbl.includes('health')) switchTab('health');
        else if (lbl.includes('expansion')) switchTab('scans');
        else switchTab(act.tab);
      }
    });

    function handleErrorBarClick(e) {
      const row = e.target.closest('.bar-row[data-bar-idx]');
      if (!row || !state.analyticsData) return;
      const errObj = (state.analyticsData.topErrors || [])[Number(row.dataset.barIdx)];
      if (!errObj) return;
      jumpToSourcesFilter({ stage: errObj.stage, errorFilter: errObj.error.replace(/\.\.\.$/, '') });
    }
    document.getElementById('overviewErrorBars').addEventListener('click', handleErrorBarClick);
    document.getElementById('errorBars').addEventListener('click', handleErrorBarClick);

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

    // ---- LIVE TV CHANNELS + FAVORITES + GROUP HIDE + LIVE EPG ----
    document.getElementById('toggleGroupsPanelBtn').addEventListener('click', () => {
      document.getElementById('groupsManagerPanel').classList.toggle('open');
    });

    function renderGroupsManager(groups) {
      const list = document.getElementById('groupsPillsList');
      const btn = document.getElementById('toggleGroupsPanelBtn');
      if (!list || !Array.isArray(groups)) return;
      const hiddenCount = groups.filter((g) => g.hidden).length;
      btn.textContent = hiddenCount > 0 ? 'Manage Groups (' + hiddenCount + ' hidden)' : 'Manage Groups';
      list.innerHTML = groups.length
        ? groups.map((g) =>
            '<div class="group-chip' + (g.hidden ? ' hidden' : '') + '">' +
              '<span><strong>' + esc(g.group) + '</strong> <span class="muted">(' + fmtNum(g.channels) + ')</span></span>' +
              '<button class="btn ' + (g.hidden ? 'ok' : 'danger') + ' sm" data-group-toggle="' + esc(g.group) + '" data-next-hidden="' + (g.hidden ? '0' : '1') + '" type="button">' + (g.hidden ? 'Show' : 'Hide') + '</button>' +
            '</div>'
          ).join('')
        : '<div class="muted" style="font-size:0.78rem;">No active Live TV groups yet.</div>';
    }

    async function loadChannels() {
      const params = new URLSearchParams({ page: String(state.chPage), pageSize: String(state.chPageSize) });
      const genre = document.getElementById('chGenreSelect').value;
      const search = document.getElementById('chSearchInput').value.trim();
      if (genre) params.set('genre', genre);
      if (search) params.set('search', search);

      const res = await fetchApi('/api/channels?' + params.toString());
      if (!res.ok) return;
      const data = await res.json();

      if (Array.isArray(data.groups)) {
        renderGroupsManager(data.groups);
      }

      const sel = document.getElementById('chGenreSelect');
      if (Array.isArray(data.genres)) {
        state.chGenresLoaded = true;
        const cur = sel.value;
        sel.innerHTML = '<option value="">All Live TV genres (' + data.genres.length + ')</option>' +
          data.genres.map((g) => '<option value="' + esc(g) + '">' + esc(g) + '</option>').join('');
        if (cur && data.genres.includes(cur)) sel.value = cur;
      }

      const totalPages = Math.max(1, Math.ceil((data.total || 0) / state.chPageSize));
      if (state.chPage > totalPages) { state.chPage = totalPages; return loadChannels(); }
      document.getElementById('chPageInfo').textContent = 'Page ' + state.chPage + ' of ' + totalPages + ' (' + fmtNum(data.total) + ' channels)';
      document.getElementById('chPrevBtn').disabled = state.chPage <= 1;
      document.getElementById('chNextBtn').disabled = state.chPage >= totalPages;

      document.getElementById('channelsGrid').innerHTML = (data.items || []).length
        ? data.items.map((ch) => {
            const displayName = cleanDisplayName(ch.name);
            const initials = makeChannelInitials(ch.name);
            const bg = avatarStyle(displayName);
            const isDivider = isDecorativeDivider(ch.name);
            const logoHtml = ch.logo
              ? '<div class="channel-logo-wrap"><img class="channel-logo" src="' + esc(ch.logo) + '" alt="" loading="lazy" data-initials="' + esc(initials) + '" data-bg="' + esc(bg) + '" onerror="fallbackLogo(this)" /></div>'
              : '<div class="channel-logo-wrap"><div class="channel-logo-ph" style="background:' + esc(bg) + ';">' + esc(initials) + '</div></div>';
            const mirrorsHtml = (ch.streams || []).map((s) =>
              '<div class="mirror-row">' +
                '<div class="mirror-meta">' +
                  '<div class="mirror-name" title="' + esc(s.rawName) + '">' + esc(cleanDisplayName(s.rawName)) + '</div>' +
                  '<div class="mirror-tech">' + esc([s.sourceType, s.resolution, s.videoCodec, s.latencyMs != null ? s.latencyMs + 'ms' : null, s.hasHeaders ? 'headers' : null].filter(Boolean).join(' • ')) + '</div>' +
                '</div>' +
                '<div class="actions nowrap">' +
                  '<button class="btn secondary sm" data-copy-url="' + esc(s.url) + '" type="button" title="Copy stream URL">Copy</button>' +
                  '<a class="btn secondary sm" href="vlc://' + esc(s.url) + '" title="Open stream in VLC">VLC</a>' +
                  '<button class="btn secondary sm" data-probe-id="' + s.id + '" type="button">Probe</button>' +
                  '<button class="btn danger sm" data-toggle-id="' + s.id + '" data-next-active="0" type="button">Hide</button>' +
                '</div>' +
              '</div>'
            ).join('');
            return '<div class="channel-card' + (ch.isFavorite ? ' favorite' : '') + '">' +
              '<div class="channel-top">' + logoHtml +
                '<div class="channel-info">' +
                  '<div class="channel-name" title="' + esc(ch.name) + '">' + esc(displayName) + '</div>' +
                  '<div class="channel-sub" title="' + esc(ch.group) + '">' + esc(ch.group) + ' • ' + ch.streamCount + ' mirror' + (ch.streamCount === 1 ? '' : 's') + '</div>' +
                  '<div class="channel-pills">' +
                    (ch.isFavorite ? '<span class="pill valid_media">★ Pinned</span>' : '') +
                    (ch.bestResolution ? '<span class="pill playable">' + esc(ch.bestResolution) + '</span>' : '') +
                    (ch.bestSourceType ? '<span class="pill ' + esc(ch.bestSourceType) + '">' + esc(ch.bestSourceType) + '</span>' : '') +
                    (ch.bestLatencyMs != null ? '<span class="pill">' + esc(ch.bestLatencyMs) + 'ms</span>' : '') +
                    (isDivider ? '<span class="pill valid_media">Promo/Divider</span>' : '') +
                    (ch.inGrace ? '<span class="pill valid_media">Grace</span>' : '') +
                  '</div>' +
                '</div>' +
                '<div class="actions nowrap">' +
                  '<button class="btn ' + (ch.isFavorite ? 'fav-on' : 'secondary') + ' sm" data-fav-id="' + esc(ch.id) + '" data-next-fav="' + (ch.isFavorite ? '0' : '1') + '" type="button" title="' + (ch.isFavorite ? 'Unpin favorite' : 'Pin to top of Stremio') + '">' + (ch.isFavorite ? '★' : '☆') + '</button>' +
                  '<button class="btn purple sm" data-epg-id="' + esc(ch.id) + '" type="button" title="Fetch live Now/Next EPG">EPG</button>' +
                '</div>' +
              '</div>' +
              '<div class="epg-box" data-epg-box="' + esc(ch.id) + '"></div>' +
              '<div class="mirror-list">' + mirrorsHtml + '</div>' +
            '</div>';
          }).join('')
        : '<div class="muted">No matching Live TV channels</div>';
    }

    // ---- VOD EXPLORER ----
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
                '<div class="muted" style="font-size:0.7rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="' + esc(item.group || '') + '">' + esc(item.group || '') + '</div>' +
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
        if (m.description) parts.push('<div style="font-size:0.83rem;color:var(--muted);">' + esc(m.description) + '</div>');
        for (const [season, eps] of [...bySeason.entries()].sort((a, b) => a[0] - b[0])) {
          parts.push('<div><h3 style="margin:6px 0 8px;font-size:0.88rem;">Season ' + esc(season) + ' (' + eps.length + ')</h3>' +
            '<div class="table-wrap"><table><thead><tr><th>Ep</th><th>Title</th><th>Overview</th></tr></thead><tbody>' +
            eps.map((ep) => '<tr><td>E' + esc(ep.episode) + '</td><td><strong>' + esc(ep.title) + '</strong></td><td class="muted">' + esc(ep.overview || '') + '</td></tr>').join('') +
            '</tbody></table></div></div>');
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

    // ---- SOURCES & PROBE LAB ----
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
          '<td><strong>' + esc(s.raw_name) + '</strong><div style="font-size:0.73rem;" class="muted">' + esc(s.raw_group || 'General') + '</div></td>' +
          '<td>' + esc(s.source_type) + '<div style="font-size:0.72rem;" class="muted">' + esc(s.origin_type) + '</div></td>' +
          '<td><span class="pill ' + esc(s.stage) + '">' + esc(s.stage) + '</span></td>' +
          '<td>' + (s.is_active ? '<span class="ok">Yes</span>' : '<span class="muted">No</span>') + '</td>' +
          '<td>' + (s.present_in_doc ? 'Yes' : '<span class="warn">Missing</span>') + '</td>' +
          '<td>' + esc([s.resolution, s.video_codec, s.latency_ms != null ? s.latency_ms + 'ms' : null].filter(Boolean).join(' • ') || '-') + '</td>' +
          '<td class="url-cell"><div class="url-cell-wrap"><span class="url-text" data-masked="' + esc(s.masked_url || s.url) + '" data-full="' + esc(s.url) + '">' + esc(s.masked_url || s.url) + '</span><span class="url-inline-actions">' +
            (s.masked_url && s.masked_url !== s.url ? '<button class="link-btn" data-reveal-url="1" type="button">Reveal</button>' : '') +
            '<button class="link-btn" data-copy-url="' + esc(s.url) + '" type="button">Copy</button>' +
          '</span></div></td>' +
          '<td style="max-width:210px;color:var(--bad-bright);font-size:0.75rem;">' + esc(s.last_error || '') + '</td>' +
          '<td style="white-space:nowrap;">' +
            '<div class="actions nowrap">' +
              '<button class="btn secondary sm" data-probe-id="' + s.id + '" type="button">Probe</button>' +
              '<button class="btn ' + (s.is_active ? 'danger' : 'ok') + ' sm" data-toggle-id="' + s.id + '" data-next-active="' + (s.is_active ? '0' : '1') + '" type="button">' + (s.is_active ? 'Disable' : 'Enable') + '</button>' +
            '</div>' +
          '</td>' +
        '</tr>'
      ).join('') || '<tr><td colspan="9" class="muted">No matching sources</td></tr>';
    }

    // Delegate Copy, Reveal, Favorite, Group Hide, EPG, Probe & Toggle clicks
    document.body.addEventListener('click', async (e) => {
      const copyBtn = e.target.closest('button[data-copy-url]');
      if (copyBtn) {
        copyText(copyBtn.dataset.copyUrl, 'Stream URL copied to clipboard!');
        return;
      }

      const revealBtn = e.target.closest('button[data-reveal-url]');
      if (revealBtn) {
        const wrap = revealBtn.closest('.url-cell-wrap');
        const span = wrap?.querySelector('.url-text');
        if (span) {
          const showingFull = revealBtn.dataset.shown === '1';
          span.textContent = showingFull ? span.dataset.masked : span.dataset.full;
          revealBtn.dataset.shown = showingFull ? '0' : '1';
          revealBtn.textContent = showingFull ? 'Reveal' : 'Mask';
        }
        return;
      }

      const favBtn = e.target.closest('button[data-fav-id]');
      if (favBtn) {
        const chId = favBtn.dataset.favId;
        const favorite = favBtn.dataset.nextFav === '1';
        favBtn.disabled = true;
        try {
          const res = await fetchApi('/api/channels/' + encodeURIComponent(chId) + '/favorite', {
            method: 'POST',
            body: JSON.stringify({ favorite })
          });
          const body = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(body.error || 'HTTP ' + res.status);
          toast(favorite ? 'Channel pinned to top of Stremio!' : 'Channel unpinned from favorites', 'ok');
          await loadChannels();
        } catch (err) {
          toast('Favorite update failed: ' + err.message, 'bad');
        } finally {
          favBtn.disabled = false;
        }
        return;
      }

      const groupBtn = e.target.closest('button[data-group-toggle]');
      if (groupBtn) {
        const group = groupBtn.dataset.groupToggle;
        const hidden = groupBtn.dataset.nextHidden === '1';
        groupBtn.disabled = true;
        try {
          const res = await fetchApi('/api/groups/toggle', {
            method: 'POST',
            body: JSON.stringify({ group, hidden })
          });
          const body = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(body.error || 'HTTP ' + res.status);
          toast('Group "' + group + '" ' + (hidden ? 'hidden from Stremio' : 'restored to Stremio'), hidden ? 'warn' : 'ok');
          await loadChannels();
          await loadStatus();
        } catch (err) {
          toast('Group update failed: ' + err.message, 'bad');
        } finally {
          groupBtn.disabled = false;
        }
        return;
      }

      const epgBtn = e.target.closest('button[data-epg-id]');
      if (epgBtn) {
        const chId = epgBtn.dataset.epgId;
        const box = document.querySelector('[data-epg-box="' + CSS.escape(chId) + '"]');
        if (!box) return;
        if (box.classList.contains('open') && box.dataset.loaded === '1') {
          box.classList.remove('open');
          return;
        }
        epgBtn.disabled = true;
        epgBtn.textContent = '...';
        box.classList.add('open');
        box.innerHTML = '<div class="muted">Fetching live EPG...</div>';
        try {
          const res = await fetchApi('/api/channels/' + encodeURIComponent(chId) + '/epg');
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error || 'HTTP ' + res.status);
          const info = data.epg;
          box.dataset.loaded = '1';
          if (!info || (!info.now && !info.next)) {
            box.innerHTML = '<div class="muted">No live EPG data available for this channel.</div>';
          } else {
            const rows = [];
            if (info.now) {
              const span = [fmtTime(info.now.startIso || info.now.start), fmtTime(info.now.endIso || info.now.end)].filter(Boolean).join('–');
              rows.push('<div><span class="ok">NOW:</span> <strong>' + esc(info.now.title) + '</strong>' + (span ? ' <span class="muted">(' + esc(span) + ')</span>' : '') + '</div>');
              if (info.now.description) rows.push('<div class="muted" style="font-size:0.72rem;">' + esc(info.now.description.slice(0, 140)) + '</div>');
            }
            if (info.next) {
              const span = [fmtTime(info.next.startIso || info.next.start), fmtTime(info.next.endIso || info.next.end)].filter(Boolean).join('–');
              rows.push('<div><span class="accent">NEXT:</span> ' + esc(info.next.title) + (span ? ' <span class="muted">(' + esc(span) + ')</span>' : '') + '</div>');
            }
            box.innerHTML = rows.join('');
          }
        } catch (err) {
          box.innerHTML = '<div class="bad">EPG lookup failed: ' + esc(err.message) + '</div>';
        } finally {
          epgBtn.disabled = false;
          epgBtn.textContent = 'EPG';
        }
        return;
      }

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

    async function triggerScan(includeRecentlyDead, onlyNew = false) {
      const btn = onlyNew
        ? document.getElementById('scanNewBtn')
        : includeRecentlyDead
          ? document.getElementById('deepRefreshBtn')
          : document.getElementById('refreshBtn');
      btn.disabled = true;
      try {
        const res = await fetchApi('/api/refresh', {
          method: 'POST',
          body: JSON.stringify({ includeRecentlyDead, onlyNew })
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
        toast(
          onlyNew
            ? 'Fast scan started (new/unchecked links only)'
            : includeRecentlyDead
              ? 'Deep re-scan started (including recently dead)'
              : 'Smart scan started',
          'ok'
        );
        await loadStatus();
      } catch (err) {
        state.refreshErrorUntil = Date.now() + 8000;
        toast('Scan request failed: ' + err.message, 'bad');
        btn.disabled = false;
      }
    }

    document.getElementById('scanNewBtn').addEventListener('click', () => triggerScan(false, true));
    document.getElementById('refreshBtn').addEventListener('click', () => triggerScan(false, false));
    document.getElementById('deepRefreshBtn').addEventListener('click', () => triggerScan(true, false));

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
    document.getElementById('toolsReloadVodBtn').addEventListener('click', runVodReload);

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

    // ---- SCAN DOC TO WORKING DOC ----
    let docCleanMode = 'existing';
    let docCleanPollTimer = null;

    document.getElementById('docCleanModeTabs').addEventListener('click', (e) => {
      const btn = e.target.closest('.subtab[data-clean-mode]');
      if (!btn) return;
      docCleanMode = btn.dataset.cleanMode;
      document.querySelectorAll('#docCleanModeTabs .subtab').forEach((b) => b.classList.toggle('active', b === btn));
      document.getElementById('cleanModeExisting').style.display = docCleanMode === 'existing' ? '' : 'none';
      document.getElementById('cleanModeUpload').style.display = docCleanMode === 'upload' ? '' : 'none';
      document.getElementById('cleanModePaste').style.display = docCleanMode === 'paste' ? '' : 'none';
    });

    function renderWorkingDocsUI(files, job) {
      const box = document.getElementById('workingDocsBox');
      if (box) {
        box.innerHTML =
          '<div class="table-wrap"><table><thead><tr><th>Working Doc File</th><th>Working Links</th><th>Size</th><th>Generated</th><th>Action</th></tr></thead><tbody>' +
          ((files && files.length)
            ? files.map((f) =>
                '<tr>' +
                  '<td><code>' + esc(f.name) + '</code></td>' +
                  '<td><strong class="ok">' + fmtNum(f.linkCount) + '</strong></td>' +
                  '<td>' + fmtBytes(f.size) + '</td>' +
                  '<td class="muted">' + esc((f.mtime || '').slice(0, 19).replace('T', ' ')) + '</td>' +
                  '<td><a class="btn secondary sm" href="/api/working-docs/' + encodeURIComponent(f.name) + '/download">Download</a></td>' +
                '</tr>'
              ).join('')
            : '<tr><td colspan="5" class="muted">No generated working docs yet — run a scan or use the scanner above.</td></tr>') +
          '</tbody></table></div>';
      }

      const statusBox = document.getElementById('docCleanStatusBox');
      const runBtn = document.getElementById('runDocCleanBtn');
      if (!statusBox || !job) return;

      runBtn.disabled = Boolean(job.running);
      if (job.running) {
        statusBox.style.display = 'grid';
        statusBox.classList.add('scanning');
        const p = job.progress || {};
        const total = Math.max(1, (p.totalQueued || 0) + (p.playbackQueued || 0));
        const done = (p.httpCompleted || 0) + (p.playbackCompleted || 0);
        const pct = Math.min(99, Math.round((done / total) * 100));
        document.getElementById('docCleanStatusText').textContent =
          'Scanning ' + (job.inputFile || 'doc') + ' (' + (p.phase || 'starting') + '): HTTP ' +
          fmtNum(p.httpCompleted || 0) + '/' + fmtNum(p.totalQueued || 0) +
          ' • Stage 4 ' + fmtNum(p.playbackCompleted || 0) + '/' + fmtNum(p.playbackQueued || 0) +
          ' • Working ' + fmtNum(p.playableFound || 0);
        document.getElementById('docCleanStatusMeta').textContent = pct + '%';
        document.getElementById('docCleanProgressFill').style.width = Math.max(5, pct) + '%';
        if (!docCleanPollTimer) {
          docCleanPollTimer = setTimeout(pollWorkingDocsJob, 1200);
        }
      } else if (job.lastError) {
        statusBox.style.display = 'grid';
        statusBox.classList.remove('scanning');
        document.getElementById('docCleanStatusText').innerHTML = '<span class="bad">Scan failed: ' + esc(job.lastError) + '</span>';
        document.getElementById('docCleanStatusMeta').textContent = '';
        document.getElementById('docCleanProgressFill').style.width = '0%';
      } else if (job.lastResult) {
        const r = job.lastResult;
        statusBox.style.display = 'grid';
        statusBox.classList.remove('scanning');
        document.getElementById('docCleanStatusText').innerHTML = r.written
          ? '<span class="ok">' + esc(r.message) + '</span> <a class="btn ok sm" style="margin-left:8px;" href="/api/working-docs/' + encodeURIComponent(r.outputFile) + '/download">Download ' + esc(r.outputFile) + '</a>'
          : '<span class="warn">' + esc(r.message || '0 working links found') + '</span>';
        document.getElementById('docCleanStatusMeta').textContent =
          fmtNum(r.testedUrls) + ' tested • ' + fmtNum(r.workingStreams) + ' working • ' + fmtNum(r.deadOrRejected) + ' removed';
        document.getElementById('docCleanProgressFill').style.width = '100%';
      }
    }

    async function pollWorkingDocsJob() {
      docCleanPollTimer = null;
      try {
        const res = await fetchApi('/api/working-docs');
        if (!res.ok) return;
        const data = await res.json();
        renderWorkingDocsUI(data.files || [], data.job || null);
      } catch {
        // Ignore transient poll errors
      }
    }

    function fileToBase64(file) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const result = String(reader.result || '');
          const comma = result.indexOf(',');
          resolve(comma >= 0 ? result.slice(comma + 1) : result);
        };
        reader.onerror = () => reject(new Error('Could not read selected file'));
        reader.readAsDataURL(file);
      });
    }

    document.getElementById('runDocCleanBtn').addEventListener('click', async () => {
      const format = document.getElementById('cleanFormatSelect').value;
      const onePerChannel = document.getElementById('cleanOnePerChannel').checked;
      const payload = { format, onePerChannel };

      try {
        if (docCleanMode === 'existing') {
          const docFile = document.getElementById('cleanDocFileSelect').value;
          if (!docFile) { toast('Select a file in doc/ first', 'warn'); return; }
          payload.docFile = docFile;
        } else if (docCleanMode === 'upload') {
          const file = document.getElementById('cleanUploadInput').files?.[0];
          if (!file) { toast('Choose a file to upload first', 'warn'); return; }
          payload.filename = file.name;
          payload.contentBase64 = await fileToBase64(file);
          payload.saveInputToDoc = document.getElementById('cleanSaveToDoc').checked;
        } else {
          const text = document.getElementById('cleanPasteText').value.trim();
          if (!text) { toast('Paste at least one link to scan', 'warn'); return; }
          payload.filename = document.getElementById('cleanPasteName').value.trim() || 'custom-links.txt';
          payload.contentText = text;
        }

        const res = await fetchApi('/api/doc/scan-to-working', {
          method: 'POST',
          body: JSON.stringify(payload)
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) {
          toast('Scan failed: ' + (body.error || res.status), 'bad');
          return;
        }
        toast('Started scanning ' + (body.job?.inputFile || 'document') + ' for working links...', 'ok');
        renderWorkingDocsUI(state.analyticsData?.workingDocs || [], body.job);
      } catch (err) {
        toast('Could not start doc scan: ' + err.message, 'bad');
      }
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

    // Keyboard shortcuts: '/' focuses search, Escape closes modal/sidebar, 1-9 switches side tabs
    const TAB_KEYS = ['overview', 'analytics', 'channels', 'vod', 'sources', 'providers', 'scans', 'tools', 'health'];
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        document.getElementById('seriesModal').classList.remove('open');
        closeMobileSidebar();
        return;
      }
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName) || e.ctrlKey || e.metaKey || e.altKey) {
        return;
      }
      if (e.key === '/') {
        const map = { channels: 'chSearchInput', vod: 'vodSearchInput', sources: 'searchInput' };
        const target = map[state.activeTab];
        if (target) {
          e.preventDefault();
          document.getElementById(target).focus();
        }
      } else if (e.key >= '1' && e.key <= '9') {
        const nextTab = TAB_KEYS[Number(e.key) - 1];
        if (nextTab) switchTab(nextTab);
      }
    });

    async function tick() {
      try {
        const running = await loadStatus();
        if (['overview', 'analytics', 'tools', 'health'].includes(state.activeTab) || !state.analyticsData) {
          await loadAnalytics();
        }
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
