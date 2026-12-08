# Stremio `doc/` IPTV Addon

Turn any local folder of raw IPTV playlists, spreadsheets, or link dumps into a fast, verified, self-hosted **Stremio** addon — complete with an **OLED dark-mode command center**, **4-stage playback verification**, **Live EPG**, **Xtream VOD (Movies & TV Shows)**, and **automatic working-links doc generation**.

![OLED Command Center — Overview](docs/dashboard.png)

---

## Key Features

- **4-Stage Link Verification Before Stremio Sees Anything** — Every link passes SSRF-safe HTTP reachability → M3U/HLS playlist classification → binary media sniff → real local `ffprobe`/`ffmpeg` decode check. Dead links, HTML error pages, audio-only feeds, and low-res streams stay hidden.
- **Scan Any Doc → Generate a Clean Working-Links Doc** — Drop a huge raw file (`.m3u`, `.m3u8`, `.txt`, `.md`, `.csv`, or `.docx`) into `doc/`, scan it from the **Tools & Export** tab or CLI (`npm run scan:doc`), and automatically generate a brand-new clean file in `doc/working/` containing **only verified working links** — without modifying your original file.
- **OLED Dark-Mode Sidebar Dashboard** — True pitch-black `#000000` UI with 9 organized side tabs: Overview, Analytics, Live TV (with favorites pinning, 1-click group hiding, Live EPG lookup, Copy/VLC launch & mirror probing), Movies & TV Shows browser (SQLite FTS5 instant search), Sources & Probe Lab (masked credentials), Providers & Telemetry, Scans & Expansion, Tools & Export, and Health & Activity.
- **Built-in Local Xtream Codes API Server (IPTVnator / TiviMate / Kodi)** — Connect any desktop or TV IPTV app to `http://127.0.0.1:7000` via Xtream Codes login (`local` / `local`) to access ALL verified Live TV channels, merged Movies, TV Shows, Live EPG, and auto-failover streams from one unified server.
- **Smarter Playback Quality** — Verifies and prefers HLS (`.m3u8`) siblings on Xtream Live TV, enforces optional HD floor (`MIN_LIVE_HEIGHT=720`), auto-filters audio-only feeds, promo dividers, and VOD-in-LiveTV files, skips slow/dead VOD portals (`VOD_MIN_SPEED_KBPS=350`), groups backup mirrors per channel/movie, links IMDb IDs for OpenSubtitles/Cinemeta, and includes an opt-in HMAC-signed HTTPS stream relay (`/play/:token`) with HLS segment proxying and automatic mirror failover.
- **Outage Protection & Crash Recovery** — Two-phase scan commits, a circuit breaker that preserves your last-known-good catalog during provider outages, and configurable grace windows.

---

## Dashboard Tour

### Live TV Channel Explorer & On-Demand Live EPG
Grouped channels as surfaced in Stremio with resolution/protocol pills, instant **Now / Next EPG** lookup, and per-mirror live **Probe** & **Hide** controls.

![Live TV Explorer & Live EPG](docs/live-tv.png)

### Scan Doc → Generate Working Links Doc
Pick any file in `doc/`, upload a local file, or paste raw links to run a full 4-stage scan and output a brand-new clean `.m3u` or `.txt` into `doc/working/` with one-click download.

![Scan Doc & Generate Working Links Doc](docs/tools-working-doc.png)

### Analytics & Failure Breakdown
Track stream survival across the 4-stage verification funnel, click any failure reason to jump straight into the Probe Lab, and inspect resolution, protocol, codec, Live TV, and VOD genre distributions.

![Analytics & Verification Funnel](docs/analytics.png)

### Providers, VOD Portals & Host Telemetry
Inspect measured VOD portal throughput (MB/s), active vs. max connection capacity, account expiry, active Live TV channels per provider, and host reliability bars.

![Providers & Host Telemetry](docs/providers-telemetry.png)

---

## End-to-End Installation Guide

### Step 1 — Install Prerequisites

You need **Node.js 22.5+** (uses built-in `node:sqlite`) and **`ffmpeg` + `ffprobe`** on your `PATH`.

<details>
<summary><strong>Linux (Ubuntu / Debian)</strong></summary>

```bash
sudo apt update
sudo apt install -y ffmpeg curl git
# Install Node.js 22+ (e.g. via NodeSource or nvm)
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
```
</details>

<details>
<summary><strong>Linux (Arch / Manjaro)</strong></summary>

```bash
sudo pacman -S --needed nodejs npm ffmpeg git
```
</details>

<details>
<summary><strong>Linux (Fedora)</strong></summary>

```bash
sudo dnf install -y nodejs ffmpeg git
```
</details>

<details>
<summary><strong>macOS (Homebrew)</strong></summary>

```bash
brew install node ffmpeg git
```
</details>

<details>
<summary><strong>Windows (winget)</strong></summary>

```powershell
winget install OpenJS.NodeJS.LTS Gyan.FFmpeg Git.Git
```
</details>

Verify both tools are installed:

```bash
node -v        # >= v22.5.0
ffmpeg -version && ffprobe -version
```

---

### Step 2 — Clone & Install Dependencies

```bash
git clone https://github.com/GeneticxCln/stremio-doc-iptv-addon.git
cd stremio-doc-iptv-addon
npm install
```

---

### Step 3 — Add Your Links to `doc/`

Create the `doc/` folder (created automatically on first run) and drop in one or more files in **any** supported format:

| Format | Supported Syntax |
| :--- | :--- |
| `.m3u` / `.m3u8` | Standard `#EXTM3U` / `#EXTINF` playlists, `#EXTVLCOPT`, `#EXTHTTP`, Kodi pipe headers |
| `.txt` / `.md` | Bare URLs, `Channel Name \| https://...`, `Group \| Channel Name \| https://...`, Markdown `[Name](url)`, or embedded `#EXTM3U` |
| `.csv` | Columns with header (`name,url,group,logo,tvg_id,user_agent,referer`) or headerless rows |
| `.docx` | Word documents containing plain links or embedded hyperlinks |

> **Remote Playlists & Xtream Portals:** Remote `.m3u` URLs and Xtream `get.php` / `player_api.php` URLs inside `doc/` are expanded automatically during scans. Both UTF-8 and UTF-16LE exports are supported.

Example `doc/my-links.txt`:

```text
Sports | Sky Sports Main Event | https://provider.example/live/sky-main.m3u8
News | BBC News HD | https://provider.example/live/bbc-news.m3u8
https://provider.example/get.php?username=USER&password=PASS&type=m3u_plus
```

---

### Step 4 — Start the Addon & Open the Dashboard

```bash
npm start
```

- **OLED Dashboard:** http://127.0.0.1:7000/
- **Stremio Manifest:** `http://127.0.0.1:7000/manifest.json`

On first start, the server boots immediately and begins verifying your `doc/` links in the background. You can watch live progress in the dashboard top bar or terminal.

---

### Step 5 — Install in Stremio (Local Desktop)

1. Open the dashboard at http://127.0.0.1:7000/ and click **Install in Stremio** (bottom-left of the sidebar), **or**:
2. In **Stremio Desktop** → **Addons** → **+ Add Addon** → paste:
   ```
   http://127.0.0.1:7000/manifest.json
   ```
3. Browse your verified **Live TV** catalog (plus **Movies** & **TV Shows** if you enable VOD in Step 6).

---

### Use With IPTVnator, TiviMate, Kodi & Any Xtream Codes Player

This addon includes a **built-in loopback-guarded Xtream Codes API v2 server** so apps like **IPTVnator** can load your entire verified Live TV + Movies + TV Shows + EPG library in one unified account (with automatic mirror failover):

1. Open **IPTVnator** → click **+ Add Playlist** → **Add via Xtream Codes** (or **Xtream IPTV**).
2. Fill in:
   - **Server URL:** `http://127.0.0.1:7000`
   - **Username:** `local`
   - **Password:** `local` *(or your `ADMIN_TOKEN` if configured)*
3. Click **Add** — IPTVnator immediately loads:
   - **Live TV** — all verified HD channels with favorites pinned first, hidden groups excluded, and Live Now/Next EPG
   - **Movies & Series** — all merged VOD movies and TV shows from your fast portals (seasons & episodes loaded on demand)
   - **Auto-Failover Streams** — `/live/*`, `/movie/*`, and `/series/*` automatically fail over across backup mirrors when `ENABLE_STREAM_RELAY=true`

> **Tip for IPTVnator:** In IPTVnator **Settings → Video Player**, choose **MPV** or **VLC** for smooth H.265/HEVC, AC3/EAC3, and MPEG-TS playback.
>
> **Prefer plain M3U (Live TV only)?** Use **Add via URL** with `http://127.0.0.1:7000/api/export/m3u?onePerChannel=1` or `http://127.0.0.1:7000/get.php?username=local&password=local`.

### Native Kodi 20 / 21 Video Add-on (`plugin.video.doc.iptv.zip`)

For **Kodi 20 (Nexus)** and **Kodi 21 (Omega)**, a custom **full-screen OLED Sidebar App UI** + classic directory add-on is included right in `kodi/plugin.video.doc.iptv.zip` (and downloadable from the dashboard's **Tools & Export** tab at `http://127.0.0.1:7000/api/kodi-addon.zip`). Because it queries the server's paginated SQLite FTS5 API directly, browsing and searching 80k+ movies and 13k+ TV shows is instant with zero RAM lag:

1. In Kodi → **Settings** → **System** → **Add-ons** → enable **Unknown sources**.
2. Go to **Add-ons** → **Install from zip file** → select `kodi/plugin.video.doc.iptv.zip`.
3. Open **Video Add-ons → Doc M3U IPTV** — launches directly into the pure `#000000` OLED interface with left sidebar navigation (**Live TV**, **Movies**, **TV Shows**, **Search**, **Genres**, **NSFW**), a 4×3 poster grid, and a live right-hand Inspector pane with **Play**, **Live EPG / Mirror Picker**, and **★ Pin Favorite** controls.
4. All `plugin://plugin.video.doc.iptv/?action=...` paths also work as native Kodi Home Screen widgets (Arctic Fuse 2, Nimbus, etc.), or toggle **Launch Custom Full-Screen OLED Interface** in Add-on Settings to use classic Kodi lists.
5. Rebuild the zip anytime after editing `kodi/plugin.video.doc.iptv/` with `npm run build:kodi`.

---

### Step 6 (Optional) — Add Movies, TV Shows & NSFW Catalogs (Xtream VOD)

If you have credentialed Xtream portals with Movies or TV Shows:

1. Create `data/portals.txt` with one Xtream portal URL per line:
   ```text
   https://portal-one.example/get.php?username=USER&password=PASS&type=m3u_plus
   https://portal-two.example/player_api.php?username=USER&password=PASS
   ```
2. Run the VOD importer (probes every portal for live health, download speed, account expiry, and connection limits; skips slow/dead portals below `VOD_MIN_SPEED_KBPS=350` and merges multi-portal mirrors):
   ```bash
   npm run import:vod
   ```
3. Later, merge newly added titles **without restarting the server** (the running server hot-reloads `data/vod-cache.json` automatically):
   ```bash
   npm run refresh:vod
   ```

> **Tip:** Filter VOD catalogs by language tag using `VOD_INCLUDE_LANGUAGES=en,uk,us` or `VOD_EXCLUDE_LANGUAGES=ar,tr,fr`.

---

### Step 7 (Optional) — Watch on Any Device (TV, Phone, Stremio Web via HTTPS Tunnel)

Stremio on Smart TVs, phones, and Stremio Web cannot connect to `127.0.0.1`. You can expose **only** the Stremio protocol endpoints through a secret unguessable path using a free SSH tunnel ([srv.us](https://srv.us/)) while keeping your dashboard and `/api/*` endpoints strictly local:

1. Generate a private tunnel SSH key and random secret path once (stored privately in `data/`):
   ```bash
   mkdir -p data
   ssh-keygen -t ed25519 -N "" -f data/tunnel-key
   openssl rand -hex 16 > data/tunnel-secret
   chmod 600 data/tunnel-secret
   ```
2. Start the addon with the signed stream relay enabled (fixes HTTP-only streams & custom headers on Stremio Web/TV):
   ```bash
   ENABLE_STREAM_RELAY=true MIN_LIVE_HEIGHT=720 npm start
   ```
3. In two separate terminals (or via `systemd` in Step 8), run the secret proxy and SSH tunnel:
   ```bash
   node scripts/secret-proxy.js
   npm run tunnel
   ```
4. Copy your public Stremio install URL from `data/tunnel-manifest-url.txt` (or click **Copy Tunnel** in the dashboard sidebar) and paste it into Stremio on your TV, phone, or browser.

---

### Step 8 (Optional) — Run Automatically in the Background on Linux (`systemd`)

Install user-level `systemd` services and timers (no `sudo` required) for:
- `stremio-doc-addon.service` — Main addon (`MIN_LIVE_HEIGHT=720`, `ENABLE_STREAM_RELAY=true`, `XTREAM_PREFER_HLS=true`, `ENABLE_EPG=true`)
- `stremio-doc-proxy.service` — Secret-path reverse proxy (keeps dashboard private)
- `stremio-doc-tunnel.service` — Persistent HTTPS tunnel (`srv.us`)
- `stremio-doc-health.timer` — Automated health check every 2 minutes
- `stremio-doc-vod-refresh.timer` — Incremental VOD refresh every 6 hours

```bash
npm run services:install
```

Useful management commands:

```bash
systemctl --user status stremio-doc-addon stremio-doc-proxy stremio-doc-tunnel
systemctl --user restart stremio-doc-addon
systemctl --user list-timers | grep stremio-doc-
journalctl --user -u stremio-doc-addon -f
npm run health
```

---

## Scan a Doc → Generate a Clean Working-Links Doc

Whenever you have a big document full of mixed working and broken links, this addon can scan it and output a **brand-new clean document containing only verified working streams** — never overwriting your original file.

### 1. Automatic (Drop a File into `doc/`)
By default (`AUTO_GENERATE_WORKING_DOCS=true`), whenever you drop any file (e.g. `doc/huge-list.txt`, `doc/dump.docx`, `doc/iptv.m3u`) into `doc/`:
1. The file watcher automatically scans and verifies all links (including remote M3U/Xtream expansions).
2. A clean file `doc/working/<original-name>-working.m3u` is automatically generated containing **only verified Stage 4 playable streams** from that document.
3. Because `doc/working/` is a subfolder, it never triggers a re-scan loop and leaves your original file untouched.

### 2. From the OLED Dashboard (**Tools & Export** Tab)
Open **Tools & Export** → **Scan Doc & Generate Working Links Doc**:
- **Pick File in `doc/`**, **Upload File** (`.m3u`, `.m3u8`, `.txt`, `.md`, `.csv`, `.docx` up to 12 MB), or **Paste Links** directly.
- Choose output format: **Clean M3U Playlist (`.m3u`)** (with `#EXTINF`, logos, groups, and custom headers) or **Clean Pipe Text (`.txt`)** (`Group | Channel Name | URL`).
- Optionally check **Keep only best working stream per channel** to deduplicate mirrors by highest resolution and lowest latency.
- Watch live scan progress and download the resulting file with one click from **Generated Working Docs (`doc/working/`)**.

### 3. From the CLI (`npm run scan:doc`)
Scan any document anywhere on disk in an isolated run (does not interrupt a running server):

```bash
# Scan doc/huge-links.txt -> writes doc/working/huge-links-working.m3u
npm run scan:doc -- doc/huge-links.txt

# Scan a Word doc, keep only the best stream per channel, write custom path
npm run scan:doc -- ~/Downloads/iptv-dump.docx --out doc/working/clean-tv.m3u --one-per-channel

# Output clean pipe-delimited plain text (.txt) instead of M3U
npm run scan:doc -- doc/raw-list.m3u --format txt
```

### Flattening `doc/tv.txt`
If you also want a single merged `doc/tv.txt` across all active streams (with automatic backups to `data/backups/`):

```bash
npm run regen:doc -- --dry-run          # Preview counts without writing
npm run regen:doc                       # Keep all playable backup mirrors
npm run regen:doc -- --one-per-channel  # Keep only the best stream per channel
```

Set `AUTO_REGENERATE_DOC=false` if you want to keep raw remote portal URLs in `doc/tv.txt` instead of flattening them.

---

## How 4-Stage Link Verification Works

1. **Stage 1 — Reachable:** Connects via an SSRF-safe, DNS-pinned HTTP client (blocks loopback, private LAN, CGNAT, link-local, and cloud metadata IPs; re-validates every redirect) and rejects HTML/JSON error pages.
2. **Stage 2 — Valid Playlist:** Distinguishes IPTV channel lists (expanded for their channels, never served as a direct stream) from HLS master/media playlists (selecting the highest-resolution variant).
3. **Stage 3 — Valid Media:** Verifies genuine media bytes (multi-packet 188-byte MPEG-TS sync or container magic bytes).
4. **Stage 4 — Playable:** Downloads a small bounded sample and runs local `ffprobe` + `ffmpeg` decode checks with `-protocol_whitelist file,pipe` (subprocesses never touch the network), capturing resolution, video codec, audio codec, and latency.

---

## Configuration (Environment Variables)

All settings are optional and work out of the box with safe defaults.

### Server, Security & Streaming
| Variable | Default | Description |
| :--- | :--- | :--- |
| `HOST` / `PORT` | `127.0.0.1` / `7000` | Bind address and port. Always set `ADMIN_TOKEN` if binding beyond loopback. |
| `ADMIN_TOKEN` | *(empty)* | Token required (`X-Admin-Token`) for control endpoints (`POST /api/*`) and non-loopback dashboard access. |
| `ENABLE_STREAM_RELAY` | `false` | Enables HMAC-signed SSRF-safe `/play/:token` relay (persistent `data/relay-secret`, HLS segment proxying & automatic mirror failover). |
| `RELAY_MAX_CONCURRENT` | `8` | Max simultaneous relayed streams (protects `max_connections` on upstream Xtream accounts). |
| `RELAY_PROXY_HLS_SEGMENTS` | `true` | Rewrites relayed HLS `.m3u8` segments through signed `/play/` tokens for HTTPS/header compatibility. |
| `TRUSTED_PRIVATE_CIDRS` | *(empty)* | Comma-separated LAN CIDRs allowed for local tuners (e.g. `192.168.1.0/24`). |
| `GROUPING_MODE` | `tvg-id` | Mirror grouping strategy: `tvg-id` (safe default), `none` (1:1), or `fuzzy-name`. |
| `ENABLE_EPG` | `true` | Enables live Xtream Now/Next EPG on Live TV streams and dashboard cards. |
| `ENABLE_CINEMETA_LOOKUP` | `true` | Resolves IMDb `tt...` IDs for VOD titles so Stremio OpenSubtitles & Cinemeta metadata work. |

### Verification & Quality Guardrails
| Variable | Default | Description |
| :--- | :--- | :--- |
| `MIN_LIVE_HEIGHT` | `0` | Minimum Live TV video height in pixels (e.g. `720` to hide SD streams; set to `720` in the `systemd` unit). |
| `REQUIRE_VIDEO_STREAM` | `true` | Excludes audio-only / radio feeds from Live TV catalogs. |
| `FILTER_PROMO_DIVIDERS` | `true` | Excludes fake provider promo/divider loop entries (`###`, `===`, `---`, `/brand/intro/`) from Live TV. |
| `FILTER_VOD_IN_LIVE_TV` | `true` | Excludes `.mp4`/`.mkv`/`.avi` VOD files mixed into Live TV playlists. |
| `XTREAM_PREFER_HLS` | `true` | Surfaces `.m3u8` HLS sibling before raw `.ts` on Xtream Live TV for smoother playback. |
| `HTTP_CONCURRENCY` / `HTTP_PER_HOST` | `10` / `2` | Parallel Stage 1–3 HTTP workers globally / per host. |
| `PLAYBACK_CONCURRENCY` / `PLAYBACK_PER_HOST` | `3` / `1` | Parallel Stage 4 `ffprobe`/`ffmpeg` workers globally / per host. |
| `MAX_CONSECUTIVE_FAILS` / `GRACE_WINDOW_MINUTES` | `2` / `120` | Failures and grace period before deactivating a previously working channel. |

### Remote Playlists, VOD & Working Docs
| Variable | Default | Description |
| :--- | :--- | :--- |
| `EXPAND_REMOTE_M3U` | `true` | Automatically expand remote IPTV M3U URLs found in `doc/`. |
| `XTREAM_JSON_API` | `true` | Use Xtream `player_api.php` JSON for Live TV expansion (falls back to M3U). |
| `REMOTE_M3U_MAX_CHANNELS` | `5000` | Max unique channels extracted from remote playlists per scan. |
| `VOD_MIN_SPEED_KBPS` | `350` | Skip Xtream VOD portals slower than this measured throughput during `import:vod`. |
| `VOD_INCLUDE_LANGUAGES` / `VOD_EXCLUDE_LANGUAGES` | *(empty)* | Comma-separated language prefix filters for VOD catalogs (e.g. `en,uk`). |
| `AUTO_GENERATE_WORKING_DOCS` | `true` | Auto-generate `doc/working/<name>-working.m3u` per doc after each committed scan. |
| `AUTO_REGENERATE_DOC` | `true` | Auto-flatten `doc/tv.txt` with verified playable streams after each committed scan. |
| `SMART_STARTUP_SCAN` | `true` | Skips redundant full startup scans on restart when a recent committed scan is fresh and `doc/` is unchanged. |
| `SCAN_RESULTS_KEEP_SCANS` | `20` | Automatically prunes `scan_results` older than the latest N scans to keep SQLite compact. |
| `SCAN_INTERVAL_MINUTES` | `60` | Background re-verification interval (`0` disables scheduled scans). |

---

## Testing

Run the full automated unit & regression test suite:

```bash
npm test
```

Run the self-contained end-to-end acceptance suite (spawns local FFmpeg test streams without touching your real `doc/` or `data/`):

```bash
npm run acceptance:ci   # Automated pass/fail check
npm run acceptance      # Stays running so you can test directly in Stremio Desktop
```

---

## Privacy & Security Notes

- `doc/` and `data/` are both git-ignored — never commit playlist files, `data/portals.txt`, `data/vod-cache.json`, `data/tunnel-key`, or `data/tunnel-secret`.
- Dashboard and `/api/*` endpoints never emit wildcard CORS headers; only Stremio protocol routes (`/manifest.json`, `/catalog/*`, `/meta/*`, `/stream/*`) send `Access-Control-Allow-Origin: *`.
- All outbound HTTP fetches enforce DNS-pinned SSRF protection, and `ffprobe`/`ffmpeg` run strictly offline on bounded local sample files (`-protocol_whitelist file,pipe`).
