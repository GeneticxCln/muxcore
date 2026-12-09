<div align="center">

# Doc M3U IPTV — Control Center & Multi-Client Media Engine

[![Release](https://img.shields.io/github/v/release/GeneticxCln/stremio-doc-iptv-addon?style=flat-square&color=38bdf8)](https://github.com/GeneticxCln/stremio-doc-iptv-addon/releases)
[![CI](https://img.shields.io/github/actions/workflow/status/GeneticxCln/stremio-doc-iptv-addon/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/GeneticxCln/stremio-doc-iptv-addon/actions/workflows/ci.yml)
[![Node](https://img.shields.io/badge/Node.js-22.5%2B-10b981?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org)
[![Tauri 2](https://img.shields.io/badge/Tauri-2.0_Native_Linux-38bdf8?style=flat-square&logo=tauri&logoColor=white)](https://v2.tauri.app)
[![Tests](https://img.shields.io/badge/Tests-151_Passing_(133_Node_%2B_18_UI)-10b981?style=flat-square)](./test)
[![Packages](https://img.shields.io/badge/Packages-.deb_%7C_.rpm_%7C_.pkg.tar.zst_%7C_.tar.zst-a855f7?style=flat-square)](https://github.com/GeneticxCln/stremio-doc-iptv-addon/releases)

**A self-hosted IPTV & VOD media engine with a pure-OLED Web & Tauri 2 Desktop Control Center.**
Ingests raw `.m3u`, `.m3u8`, `.txt`, `.csv`, and `.docx` files from `doc/`, verifies every link through a **4-stage FFmpeg pipeline**, indexes **80,000+ Movies & 13,000+ TV Shows** in **SQLite FTS5**, and serves clean, failover-protected streams simultaneously to **Stremio**, **Kodi 20/21**, **IPTVnator / TiviMate**, **MPV**, and **VLC**.

<br/>

![Doc M3U IPTV Control Center Overview](docs/dashboard.png)

</div>

---

## Highlights in v2.5.0

- **Smart Metadata Indexing & Canonical Taxonomy (`src/metadata/classifier.js`)** — Automatically extracts **Country** (ISO-2 + flag), **Language**, **Canonical Genre / Category** (multilingual mapping), **Quality** (`4K`, `1080p`, `720p`, `SD`), normalized **`addedAt`** timestamps, **Release Year / Decade**, and **Popularity Score** across both Live TV (`tvg-country`, `tvg-language`, `tvg-id` ccTLDs, flag emojis, prefixes) and VOD (Movies & Series).
- **SQLite FTS5 & Composite Facet Indexing (Live TV + VOD v3)** — Adds indexed `channels_fts` (O(log N) rowid FTS5) + country/language/category indexes on Live TV and upgrades `vod-index.sqlite` to v3 with `vod_item_genres` (multi-genre support) and composite indexes for **sub-10ms server-side sorting** (`Popular`, `Recently Added`, `Top Rated`, `Newest Year`, `A–Z`) across 50,000+ titles.
- **Rich Stremio, Kodi & OLED UI Discovery** — Exposes **15 curated Stremio catalogs** (`Popular`, `New & Recently Added`, `By Country`, `By Language` for Movies, TV Shows & Live TV with `imdbRating` on previews), adds matching browse menus to the Kodi add-on (`v1.2.0`), and upgrades the Control Center UI (`Live TV`, `Movies & Shows`, `TV Guide`) with quick discovery presets, live-count facet filters, true server-side sorting, and Country/Language/`4K`/`NEW` card badges.

### Earlier v2.4.x Highlights

- **Real Dual-Version Auto-Updater (Server + Desktop System Packages)** — Tracks both the backend server version and the desktop app version (compiled Tauri binary via `get_desktop_version` IPC + system package via `pacman`/`dpkg`/`rpm`) with SHA-256 verified `pkexec` system upgrades and copyable fallback commands.

- **Dockable Mini-Player & Channel Zapping** — Minimize the HLS preview to a floating corner player (`I`), zap through the channel queue with `[` / `]`, and see an in-player Now/Next EPG strip with progress.
- **Smarter Live TV** — Inline Now-Playing EPG on every card, Grid/Compact-List views, quick filter pills (`1080p+`, `Multi-Mirror`, `Has EPG`, Favorites), bulk pin/move actions, a Recently Watched rail, and a live JPEG snapshot lightbox.
- **"What's On" TV Guide Search** — Search live and upcoming programmes across every channel, with a red NOW needle and one-click jump-to-now.
- **Stream Diagnostics & Health Scorecards** — DRM and geoblock classification, resolution label-mismatch flags (`4K` in the name but 1080p on the wire), and 0–10 provider/group health scores (25% latency · 40% alive ratio · 35% HD/HEVC quality).
- **Scan Pause / Resume + Live ETA**, desktop notifications on completion, and an Export menu (`.m3u`, `.csv`, `.json`) with selection/filter scopes.
- **Global Search (`Ctrl+K` or `/`)** across channels, on-air programmes, movies and shows; pinned sidebar tabs, density & accent presets, and a `?` shortcuts overlay.
- **Linux Desktop Hardening** — Bundled boot splash (fixes the blank-window regression), NVIDIA/Wayland DMA-BUF guard, tiling-WM titlebar auto-hide, HiDPI-safe window size persistence, and a non-fatal tray.
- **Security & Correctness Audit Fixes** — SSRF-safe thumbnails (ffmpeg only ever reads a locally downloaded sample), no wildcard CORS on Xtream endpoints without `ADMIN_TOKEN`, `ADMIN_TOKEN` never sent to third-party HLS hosts, URL newline-injection rejection, and cycle-safe recursive SQL.

### Platform Capabilities (since v2.0 – v2.2)

- **Stream Multiplexing (1 Upstream → N Viewers) & Live Active Streams Monitor** — Shared per-source `MultiplexHub` ring buffer lets multiple devices watch the same channel using a single provider connection slot, with real-time viewer count, Mbps throughput, and 1-click Disconnect in Overview.
- **Runtime QoS Mirror Ranking & Provider Maintenance Mode** — Real playback successes, failures, and failovers automatically rank proven mirrors to #1; 1-click Mute/Restore per host cleanly bypasses dying providers without deleting them.
- **HDHomeRun Tuner Emulation (`/discover.json`, `/lineup.json`)** — Native Live TV & DVR discovery for **Plex, Jellyfin, and Emby** alongside Stremio, Kodi, and IPTVnator.
- **XMLTV EPG Aggregator & Interactive TV Guide Tab** — Ingest external `.xml` / `.xml.gz` XMLTV feeds with dual-key matching, browse the 6-hour OLED TV Guide timeline, and serve unified `/xmltv.php` to every client.
- **On-Demand FFmpeg Web-Remux Preview** — Converts MPEG-TS/AC3 streams to browser-compatible HLS/AAC on demand right inside the Control Center preview modal.
- **GitHub Releases Auto-Updater (SHA-256 Verified)** — Polls GitHub Releases automatically on a configurable schedule, supports both public and private repos, verifies `SHA256SUMS.txt`, atomically updates the server + OLED UI + Kodi zip + local Tauri binary without touching `data/` or `doc/`, and restarts `stremio-doc-addon.service` cleanly (1-click or fully automatic).
- **Refined Pure-OLED Control Center (Web + Tauri 2 Desktop)** — Collapsible desktop sidebar rail, elevated specular `.oled-card` surfaces, Favorites filter pill in Live TV, quick stage pills in Probe Lab, live settings search, and crisp terminal Sankey flow labels.
- **Automated CI & Release Pipeline** — GitHub Actions CI (`node-and-ui` + `tauri-rust-check`) and tag-triggered release packaging (`.deb`, `.rpm`, Arch `.pkg.tar.zst`, `.tar.zst`, Kodi `.zip`, `SHA256SUMS.txt`).

- **Pure-OLED Control Center (Web + Native Tauri 2 Desktop App)** — Built with React 19, TypeScript, Tailwind CSS v4, Apache ECharts, and `hls.js`. Available both at `http://127.0.0.1:7000/` and as a `5 MB` native Linux desktop app with system tray integration and auto-service startup.
- **Interactive System Pipeline Topology & Analytics Studio** — Real-time pulsing topology diagram, 4-stage Verification **Sankey Flow**, Scan History & Throughput charts, Resolution & Dual-Ring Protocol/Codec Donuts, VOD Portal Throughput Benchmarks, and Host Reliability telemetry.
- **Built-in HLS Preview + 1-Click Native MPV / VLC Launch** — Preview live channels in-browser via `hls.js`, or launch any Live TV channel, Movie, or TV Show episode directly into hardware-accelerated **MPV** or **VLC**.
- **VOD Portals Studio** — Add/probe/remove Xtream VOD portals right from the UI, benchmark download speeds, and run full or incremental imports with live streaming console logs and hot SQLite FTS5 cache reload.
- **Systemd Service Manager, Live `journalctl` & Runtime Settings Studio** — Start/stop/restart `addon`, `proxy`, `tunnel`, and timer units, run on-demand health checks, inspect live logs, and hot-edit quality/relay/scanner settings (`data/settings.json`) without editing environment variables.
- **Multi-Client Hub** — Serves **Stremio** (Local + HTTPS Tunnel), **Kodi 20/21** (native `plugin.video.doc.iptv.zip` v1.1.4 with full-screen OLED UI), and **IPTVnator / TiviMate** (built-in local Xtream Codes API v2 server).
- **Native Linux Packages** — Pre-built `.deb`, `.rpm`, Arch/CachyOS `.pkg.tar.zst`, portable `.tar.zst`, and Kodi `.zip` attached to every GitHub Release.

---

## Visual Tour

<table>
  <tr>
    <td width="50%">
      <strong>Analytics &amp; ECharts Diagrams</strong><br/>
      <em>4-stage Sankey flow, scan throughput, resolution &amp; codec breakdowns, portal speed &amp; host reliability.</em><br/><br/>
      <img src="docs/analytics.png" alt="Analytics and Sankey Diagrams"/>
    </td>
    <td width="50%">
      <strong>Live TV Catalog &amp; Local EPG</strong><br/>
      <em>Zero-overflow OLED cards, favorites pinning, group hiding, Now/Next EPG, HLS preview, MPV/VLC launch &amp; live probe.</em><br/><br/>
      <img src="docs/live-tv.png" alt="Live TV Catalog"/>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <strong>Systemd Services, Tunnel &amp; Live Logs</strong><br/>
      <em>Manage all user services &amp; timers, run health checks, copy HTTPS tunnel manifest, and stream live journalctl output.</em><br/><br/>
      <img src="docs/services-logs.png" alt="Services and Journalctl Logs"/>
    </td>
    <td width="50%">
      <strong>Runtime Settings Studio</strong><br/>
      <em>Live-edit quality gates, signed failover relay, VOD language filters, and scanner concurrency with persistent overrides.</em><br/><br/>
      <img src="docs/settings-studio.png" alt="Runtime Settings Studio"/>
    </td>
  </tr>
</table>

<details>
<summary><strong>More Screenshots: Clients Hub (Stremio / Kodi / IPTVnator)</strong></summary>
<br/>
<img src="docs/clients-hub.png" alt="Clients Hub"/>
</details>

---

## System Architecture

```mermaid
flowchart LR
  subgraph Inputs["Local Sources"]
    DOC["doc/ Folder\n(.m3u .m3u8 .txt .csv .docx)"]
    PORTALS["data/portals.txt\n(Xtream VOD Portals)"]
  end

  subgraph Engine["Node.js Engine (:7000)"]
    SCAN["4-Stage Verifier\nHTTP · Sniff · FFmpeg"]
    SQL["SQLite + FTS5\n(Live TV + 90k VOD)"]
    RELAY["Signed Failover Relay\nHLS Proxy + EPG"]
    API["Control Center API + SSE\n+ Xtream Codes API v2"]
  end

  subgraph Clients["Control Center & Players"]
    UI["OLED Control Center\nWeb :7000 & Tauri 2 App"]
    STREMIO["Stremio\nLocal + HTTPS Tunnel"]
    KODI["Kodi 20/21\nplugin.video.doc.iptv"]
    XTREAM["IPTVnator / TiviMate\nMPV / VLC"]
  end

  DOC --> SCAN --> SQL
  PORTALS --> SQL
  SQL --> RELAY
  SQL --> API
  RELAY --> STREMIO
  RELAY --> KODI
  RELAY --> XTREAM
  API <--> UI
```

---

## Download & Install

### Option 1 — Native Linux Desktop App (GitHub Releases)

Download the package for your distribution from [**Releases (latest)**](https://github.com/GeneticxCln/stremio-doc-iptv-addon/releases/latest):

| Distribution | Package | Install Command |
| :--- | :--- | :--- |
| **Debian / Ubuntu / Mint / Pop!\_OS** | `doc-iptv-control-center_2.5.0_amd64.deb` | `sudo apt install ./doc-iptv-control-center_2.5.0_amd64.deb` |
| **Fedora / RHEL / openSUSE** | `doc-iptv-control-center-2.5.0-1.x86_64.rpm` | `sudo dnf install ./doc-iptv-control-center-2.5.0-1.x86_64.rpm` |
| **Arch Linux / CachyOS / Manjaro** | `doc-iptv-control-center-2.5.0-1-x86_64.pkg.tar.zst` | `sudo pacman -U ./doc-iptv-control-center-2.5.0-1-x86_64.pkg.tar.zst` |
| **Portable Linux (Any Distro)** | `doc-iptv-control-center-2.5.0-linux-x86_64.tar.zst` | `tar --zstd -xf doc-iptv-control-center-2.5.0-linux-x86_64.tar.zst` |
| **Kodi 20 / 21 Add-on** | `plugin.video.doc.iptv.zip` | Kodi → *Add-ons → Install from zip file* |

> [!NOTE]
> The native desktop app automatically starts `stremio-doc-addon.service` if stopped, supports optional hide-to-tray (when a system tray host is present), and connects directly to `http://127.0.0.1:7000/`. Make sure the backend server is installed below.

### Option 2 — Install Backend Server & Build from Source

**Prerequisites:** Node.js `>= 22.5.0`, `ffmpeg` & `ffprobe` in `PATH`. (Optional for desktop build: Rust `cargo` + `webkit2gtk-4.1`.)

```bash
git clone https://github.com/GeneticxCln/stremio-doc-iptv-addon.git
cd stremio-doc-iptv-addon

# Install backend + Control Center UI dependencies & build the OLED UI
npm install
npm --prefix ui install
npm run build:ui

# Drop your raw playlists (.m3u / .m3u8 / .txt / .docx) into doc/
# Start the server (Web Control Center live at http://127.0.0.1:7000/)
npm start
```

#### Install Background Systemd User Services (Recommended on Linux)

Installs `stremio-doc-addon.service`, `stremio-doc-proxy.service`, `stremio-doc-tunnel.service`, plus automated health-check and VOD refresh timers — all controllable directly from the Control Center's **Services & Logs** tab:

```bash
npm run services:install
```

#### Build Native Tauri 2 Desktop Binary & Packages Locally

```bash
# Build native release binary (ui/src-tauri/target/release/doc-iptv-control-center)
npm run build:desktop

# Build .deb, .rpm, Arch .pkg.tar.zst, and portable .tar.zst into release-artifacts/
npm run release:packages
```

---

## Connecting Clients

| Client | Connection Details |
| :--- | :--- |
| **Web Control Center** | `http://127.0.0.1:7000/` (press `Ctrl+K` for Command Palette) |
| **Stremio (Local)** | `http://127.0.0.1:7000/manifest.json` (or 1-click *Install Stremio* in sidebar) |
| **Stremio (Remote HTTPS)** | Copy your `srv.us` HTTPS manifest URL from **Clients Hub** or **Services & Logs** |
| **Kodi 20 / 21** | Download `http://127.0.0.1:7000/api/kodi-addon.zip` → *Install from zip file* |
| **IPTVnator / TiviMate** | Xtream Codes API → Server: `http://127.0.0.1:7000`, User: `local`, Pass: `local` (or `ADMIN_TOKEN`) |
| **Plex / Jellyfin / Emby** | HDHomeRun Tuner: `http://127.0.0.1:7000` · XMLTV EPG: `http://127.0.0.1:7000/xmltv.php` |
| **VLC / MPV (M3U+)** | `http://127.0.0.1:7000/get.php?username=local&password=local&type=m3u_plus&output=ts` |

---

## Core Capabilities

### 1. 4-Stage Stream Verification Engine
Every link ingested from `doc/` (including round-robin expansion of remote M3U playlists and Xtream JSON live catalogs) passes through four progressive stages:
1. **Ingest & Deduplicate** — Extracts URLs, `tvg-id`, `tvg-logo`, `group-title`, and custom `#EXTVLCOPT` / `#EXTHTTP` / Kodi pipe headers from `.m3u`, `.m3u8`, `.txt`, `.csv`, and `.docx` (UTF-8 & UTF-16).
2. **Stage 1–2 HTTP Reachability** — Bounded-body, SSRF-protected, per-host rate-limited HTTP probes.
3. **Stage 3 Media Sniff** — Detects HLS manifests, multi-packet `0x47` 188-byte MPEG-TS sync, and MP4/MKV containers while rejecting HTML error pages.
4. **Stage 4 Real FFmpeg Playback Verification** — Confirms actual decodable video/audio frames, resolution (`4K`/`1080p`/`720p`), codec (`h264`/`hevc`), and latency, with circuit-breaker protection and grace-period preservation.

### 2. SQLite + FTS5 VOD Engine (80k+ Movies & 13k+ TV Shows)
Add credentialed Xtream portals in the **VOD Portals** tab (stored locally in `data/portals.txt`, mode `0600`) and run **Incremental Refresh** or **Full Import**. Portals are speed-benchmarked, deduplicated, separated cleanly into mainstream and adult catalogs, and indexed into `data/vod-index.sqlite` with **FTS5 full-text search** for `< 1s` boot and instant search across 90,000+ titles.

### 3. Scan-Doc Cleaner (`doc/working/`)
Drop any messy playlist or paste raw URLs into the **Doc Cleaner & Files** view (or run `npm run scan:doc`) to output a verified, playable-only `.m3u` or `.txt` file under `doc/working/` ready to download or share.

### 4. Signed Failover Stream Relay & Live EPG
- Streams are served through an HMAC-signed local relay (`data/relay-secret`, mode `0600`) that enforces concurrent connection caps, proxies HLS segments cleanly, and automatically fails over to backup mirrors on upstream errors.
- Live Now/Next EPG is fetched on demand from Xtream providers and rendered in your local timezone.

---

## CLI Scripts Reference

| Command | Description |
| :--- | :--- |
| `npm start` | Start the Stremio / Xtream / Control Center server on `:7000` |
| `npm run build:ui` | Type-check and build the OLED React/Vite UI into `ui/dist/` |
| `npm run dev:ui` | Run Vite dev server with hot reload proxying to `:7000` |
| `npm run build:desktop` | Build the UI + native Tauri 2 Linux binary |
| `npm run release:packages` | Build `.deb`, `.rpm`, `.pkg.tar.zst`, `.tar.zst`, Kodi `.zip`, and `SHA256SUMS.txt` |
| `npm run import:vod` | Benchmark portals and run a full VOD catalog import |
| `npm run refresh:vod` | Incremental VOD refresh (reuses cached metadata, picks up new titles) |
| `npm run scan:doc` | CLI doc cleaner — verify any raw file into `doc/working/` |
| `npm run regen:doc` | Flatten verified active channels back into `doc/tv.txt` (with backup) |
| `npm run build:kodi` | Repackage `kodi/plugin.video.doc.iptv.zip` |
| `npm run health` | Run system health checks (`data/health.json`) |
| `npm run services:install` | Install systemd user services and timers |
| `npm test` | Run all 133 backend unit & integration tests across 24 files (Node built-in test runner) |
| `npm --prefix ui test` | Run all 16 Control Center UI interaction tests (Vitest + Testing Library) |

---

## Configuration & Runtime Settings

All key runtime knobs can be changed live in the **Settings Studio** tab (persisted to `data/settings.json`) or via environment variables (exported in your shell, or set in the systemd unit — `.env` files are **not** loaded automatically). Defaults shown are the built-in values; the systemd unit installed by `npm run services:install` additionally sets `MIN_LIVE_HEIGHT=720` and `ENABLE_STREAM_RELAY=true`:

| Variable | Default | Description |
| :--- | :--- | :--- |
| `HOST` / `PORT` | `127.0.0.1` / `7000` | Bind address and HTTP port |
| `ADMIN_TOKEN` | *(empty)* | Optional bearer / `x-admin-token` secret for mutating Control Center APIs |
| `MIN_LIVE_HEIGHT` | `0` (`720` under systemd) | Minimum vertical video resolution (px) for active Live TV streams |
| `REQUIRE_VIDEO_STREAM` | `true` | Exclude audio-only streams from Live TV |
| `FILTER_PROMO_DIVIDERS` | `true` | Hide `=== HEADER ===` divider rows & promo banners |
| `FILTER_VOD_IN_LIVE_TV` | `true` | Exclude `.mp4`/`.mkv` VOD entries from Live TV |
| `ENABLE_STREAM_RELAY` | `false` (`true` under systemd) | Route playback through the HMAC-signed mirror-failover relay |
| `RELAY_MAX_CONCURRENT` | `8` | Maximum simultaneous active relay streams |
| `RELAY_PROXY_HLS_SEGMENTS` | `true` | Proxy HLS segments through the signed relay |
| `XTREAM_PREFER_HLS` | `true` | Prefer verified `.m3u8` HLS siblings on Xtream Live channels |
| `ENABLE_EPG` | `true` | Enable live Now/Next EPG lookups |
| `VOD_MIN_SPEED_KBPS` | `350` | Minimum benchmark throughput (KB/s) for VOD portals |
| `HTTP_CONCURRENCY` | `10` | Parallel Stage 1–3 HTTP verification workers |
| `PLAYBACK_CONCURRENCY` | `3` | Parallel Stage 4 FFmpeg verification workers |
| `SMART_STARTUP_SCAN` | `true` | Skip full startup scan when `doc/` is unchanged and catalog is fresh |

---

## Security & Privacy

- **Zero Credential Leaks** — `data/` and `doc/*` (except `doc/README.md`) are strictly git-ignored. Portal URLs and stream credentials are masked in the UI and APIs by default.
- **SSRF Protection & DNS Pinning** — Outbound probes reject loopback, RFC1918 private networks, link-local, CGNAT, cloud metadata IPs, and IPv6 bypass encodings (`6to4`, `NAT64`, `Teredo`), with redirect revalidation.
- **Strict Route Isolation** — Wildcard CORS is scoped strictly to public Stremio protocol endpoints (`/manifest.json`, `/catalog`, `/meta`, `/stream`). Control Center `/api/*` routes enforce loopback access, same-origin checks, `Sec-Fetch-Site` validation, and optional `ADMIN_TOKEN`.
- **Allowlisted Host Controls** — Systemd actions only accept the 5 project units and `start|stop|restart`; external playback only accepts `mpv` or `vlc` resolved strictly by internal stream ID.

---

## Testing

```bash
npm test              # backend, API and integration suites
npm --prefix ui test  # Control Center UI interaction tests
```

Runs **24 backend test files (133 tests)** covering SSRF & DNS pinning, 4-stage verification & 500-link scanner stress tests, signed failover relay, 1→N stream multiplexing, FFmpeg Web-Remux session & protocol safety, TOCTOU thumbnail validation, secret-proxy header sanitization, runtime QoS & provider maintenance mode, HDHomeRun emulation, XMLTV EPG aggregation, SQLite FTS5 VOD v3 + Live TV facet indexing & server-side sorting, Stremio protocol contracts, local Xtream Codes API v2, doc regeneration & cleaner, dashboard security, SHA-256 verified Server + Desktop Auto-Updater, and all Control Center API routes.

The **18 UI interaction tests** (Vitest + Testing Library on jsdom) drive the real `App` shell, `HlsPreviewModal`, `SettingsView`, `GuideView`, `VodView`, and `LiveTvView`, covering global shortcuts (`Ctrl/Cmd+K`, `/`, `?`, the typing guard), dialog & Theater Player hotkey/Escape layering, SSE-stable Command Palette search, active-tab re-fetching on `ADMIN_TOKEN` save, synchronous target-switch resets across stream kinds, numeric dirty-state normalization, desktop-behind-server update banners, upcoming-program EPG gating, and server-side VOD/Live TV facet filtering & sorting.

---

## License

MIT
