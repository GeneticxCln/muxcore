<div align="center">

# MuxCore

**A self-hosted IPTV & VOD media engine with a pure-OLED web and Tauri 2 desktop control center.**

[![Release](https://img.shields.io/github/v/release/GeneticxCln/stremio-doc-iptv-addon?style=flat-square&color=38bdf8)](https://github.com/GeneticxCln/stremio-doc-iptv-addon/releases)
[![CI](https://img.shields.io/github/actions/workflow/status/GeneticxCln/stremio-doc-iptv-addon/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/GeneticxCln/stremio-doc-iptv-addon/actions/workflows/ci.yml)
[![Node](https://img.shields.io/badge/Node.js-22.5%2B-10b981?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org)
[![Tauri 2](https://img.shields.io/badge/Tauri-2.0_Native_Linux-38bdf8?style=flat-square&logo=tauri&logoColor=white)](https://v2.tauri.app)
[![Tests](https://img.shields.io/badge/Tests-165_Passing_(143_Node_%2B_22_UI)-10b981?style=flat-square)](./test)
[![Packages](https://img.shields.io/badge/Packages-.deb_%7C_.rpm_%7C_.pkg.tar.zst_%7C_.tar.zst-a855f7?style=flat-square)](https://github.com/GeneticxCln/stremio-doc-iptv-addon/releases)

</div>

MuxCore ingests raw `.m3u`, `.m3u8`, `.txt`, `.csv`, and `.docx` playlists from `doc/`, verifies every link through a **4-stage FFmpeg pipeline**, indexes **80,000+ movies and 13,000+ TV shows** in **SQLite FTS5**, and serves clean, failover-protected streams to **Stremio**, **Kodi 20/21**, **IPTVnator / TiviMate**, **Plex / Jellyfin / Emby**, **MPV**, and **VLC** — all from one local server.

![MuxCore Control Center](docs/dashboard.png)

---

## Quick start (60 seconds)

Requires Node.js `>= 22.5.0` with `ffmpeg` and `ffprobe` on `PATH`.

```bash
git clone https://github.com/GeneticxCln/stremio-doc-iptv-addon.git
cd stremio-doc-iptv-addon
npm install && npm --prefix ui install && npm run build:ui

# Drop your .m3u / .m3u8 / .txt / .csv playlists into doc/, then:
npm start
```

1. Open `http://127.0.0.1:7000/` — the first scan starts automatically.
2. Wait for **Live Channels** to go above zero (a few seconds to a few minutes, depending on playlist size).
3. Point a client at it:
   - **Stremio:** install `http://127.0.0.1:7000/manifest.json`
   - **Kodi:** download `http://127.0.0.1:7000/api/kodi-addon.zip` and install from zip
   - **IPTVnator / TiviMate:** Xtream API at `http://127.0.0.1:7000`, user/pass `local`

For packages, systemd services, and configuration, see [Install](#install) below.

---

## Highlights

- **Verified streams, not dead links** — every source passes HTTP reachability, media sniffing, and real FFmpeg playback verification before it reaches a client.
- **One catalog, many clients** — Stremio add-on, Kodi add-on, Xtream Codes API v2, HDHomeRun tuner emulation, and signed M3U exports share the same verified catalog.
- **Fast discovery** — SQLite FTS5 search plus server-side sorting and facet filters (genre, country, language, quality, year, rating) across Live TV and VOD.
- **Resilient playback** — HMAC-signed relay with mirror failover, 1→N stream multiplexing, runtime QoS mirror ranking, and provider maintenance mode.
- **Operator tooling** — OLED control center with pipeline topology, ECharts analytics, 4-stage probe lab, VOD portal manager, systemd service control, live logs, and runtime settings.
- **Native Linux desktop app** — Tauri 2 shell with tray integration, boot splash, and automatic backend startup, packaged as `.deb`, `.rpm`, Arch `.pkg.tar.zst`, and portable `.tar.zst`.

### v3.0.0 — MuxCore rebrand

The project is now **MuxCore**. Product names, desktop title, package names, Kodi add-on display name, documentation, and release artifacts use the new brand. Protocol and install identifiers are intentionally frozen so existing setups keep working:

- Stremio add-on id `local.doc.iptv.addon`, catalog ids, and `docsrc_` channel/VOD id prefixes
- Kodi add-on id `plugin.video.doc.iptv` (distributed as `muxcore-kodi-plugin.zip`)
- Database filenames, localStorage keys, and the Tauri identifier
- Legacy `stremio-doc-*.service` unit filenames, with `muxcore-*.service` aliases
- `MUXCORE_ADDON_NAME` / `MUXCORE_UPDATE_REPO` override the legacy `ADDON_NAME` / `UPDATE_REPO` variables

---

## Architecture

```mermaid
flowchart LR
  subgraph Inputs["Local Sources"]
    DOC["doc/ folder\n(.m3u .m3u8 .txt .csv .docx)"]
    PORTALS["data/portals.txt\n(Xtream VOD portals)"]
  end

  subgraph Engine["Node.js Engine (:7000)"]
    SCAN["4-Stage Verifier\nHTTP · Sniff · FFmpeg"]
    SQL["SQLite + FTS5\n(Live TV + 90k VOD)"]
    RELAY["Signed Failover Relay\nHLS proxy + EPG"]
    API["Control Center API + SSE\n+ Xtream Codes API v2"]
  end

  subgraph Clients["Control Center & Players"]
    UI["OLED Control Center\nWeb :7000 & Tauri 2 app"]
    STREMIO["Stremio\nLocal + HTTPS tunnel"]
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

## Install

### Option 1 — Native Linux desktop app

Download the package for your distribution from [**Releases (latest)**](https://github.com/GeneticxCln/stremio-doc-iptv-addon/releases/latest):

| Distribution | Package | Install |
| :--- | :--- | :--- |
| **Debian / Ubuntu / Mint / Pop!\_OS** | `muxcore-control-center_3.0.0_amd64.deb` | `sudo apt install ./muxcore-control-center_3.0.0_amd64.deb` |
| **Fedora / RHEL / openSUSE** | `muxcore-control-center-3.0.0-1.x86_64.rpm` | `sudo dnf install ./muxcore-control-center-3.0.0-1.x86_64.rpm` |
| **Arch Linux / CachyOS / Manjaro** | `muxcore-control-center-3.0.0-1-x86_64.pkg.tar.zst` | `sudo pacman -U ./muxcore-control-center-3.0.0-1-x86_64.pkg.tar.zst` |
| **Portable Linux (any distro)** | `muxcore-control-center-3.0.0-linux-x86_64.tar.zst` | `tar --zstd -xf muxcore-control-center-3.0.0-linux-x86_64.tar.zst` |
| **Kodi 20 / 21 add-on** | `muxcore-kodi-plugin.zip` | Kodi → *Add-ons → Install from zip file* |

> [!NOTE]
> The desktop app starts `stremio-doc-addon.service` if it is stopped, supports optional hide-to-tray, and connects to `http://127.0.0.1:7000/`. Install the backend below first.

### Option 2 — Backend server from source

**Prerequisites:** Node.js `>= 22.5.0`, plus `ffmpeg` and `ffprobe` in `PATH`. Optional for the desktop build: Rust `cargo` and `webkit2gtk-4.1`.

```bash
git clone https://github.com/GeneticxCln/stremio-doc-iptv-addon.git
cd stremio-doc-iptv-addon

npm install
npm --prefix ui install
npm run build:ui

# Drop your playlists into doc/
npm start   # Control Center at http://127.0.0.1:7000/
```

#### Background systemd user services (recommended on Linux)

```bash
npm run services:install
```

Installs `stremio-doc-addon.service`, `stremio-doc-proxy.service`, `stremio-doc-tunnel.service` (also exposed as `muxcore-*` aliases), plus health-check and VOD-refresh timers — all controllable from the **Services & Logs** tab.

#### Build the desktop binary and packages locally

```bash
npm run build:desktop     # ui/src-tauri/target/release/muxcore-control-center
npm run release:packages  # .deb, .rpm, Arch .pkg.tar.zst, portable .tar.zst, Kodi .zip
```

### Option 3 — Prebuilt server bundle

No build step: this tarball already contains the server, the compiled Control Center UI, and the Kodi add-on sources. Requires Node.js `>= 22.5.0`, `ffmpeg`, and `ffprobe`.

```bash
BASE=https://github.com/GeneticxCln/stremio-doc-iptv-addon/releases/download/v3.0.0
mkdir -p ~/muxcore && cd ~/muxcore
curl -fLO "$BASE/muxcore-3.0.0-server.tar.zst"
curl -fLO "$BASE/SHA256SUMS.txt"
sha256sum -c --ignore-missing SHA256SUMS.txt   # verify the download
tar --zstd -xf muxcore-3.0.0-server.tar.zst
npm ci --omit=dev
npm start                                       # http://127.0.0.1:7000/
```

Add your playlists to `doc/` before `npm start` — the file watcher picks up new ones while it runs too.

---

## Connect clients

| Client | Connection |
| :--- | :--- |
| **Web Control Center** | `http://127.0.0.1:7000/` (`Ctrl+K` for the command palette) |
| **Stremio (local)** | `http://127.0.0.1:7000/manifest.json` |
| **Stremio (remote HTTPS)** | Copy the `srv.us` manifest URL from **Clients Hub** or **Services & Logs** |
| **Kodi 20 / 21** | Download `http://127.0.0.1:7000/api/kodi-addon.zip` → *Install from zip file* |
| **IPTVnator / TiviMate** | Xtream Codes API → server `http://127.0.0.1:7000`, user `local`, pass `local` (or `ADMIN_TOKEN`) |
| **Plex / Jellyfin / Emby** | HDHomeRun tuner `http://127.0.0.1:7000` · XMLTV EPG `http://127.0.0.1:7000/xmltv.php` |
| **VLC / MPV (M3U+)** | `http://127.0.0.1:7000/get.php?username=local&password=local&type=m3u_plus&output=ts` |

---

## Core capabilities

### 4-stage stream verification
Every link from `doc/` (including round-robin remote playlist expansion and Xtream JSON catalogs) is progressively checked:

1. **Ingest & deduplicate** — extracts URLs, `tvg-id`, `tvg-logo`, `group-title`, and `#EXTVLCOPT` / `#EXTHTTP` / Kodi pipe headers from UTF-8 and UTF-16 sources.
2. **HTTP reachability** — bounded-body, SSRF-protected, per-host rate-limited probes.
3. **Media sniff** — detects HLS manifests, MPEG-TS sync packets, and MP4/MKV containers while rejecting HTML error pages.
4. **Real FFmpeg playback** — confirms decodable video/audio frames, resolution, codec, and latency, with circuit-breaker protection.

### SQLite + FTS5 VOD engine
Add credentialed Xtream portals in **VOD Portals** (stored locally in `data/portals.txt`, mode `0600`), benchmark them, then run an incremental refresh or full import. Titles are deduplicated, separated into mainstream and adult catalogs, and indexed into `data/vod-index.sqlite` for sub-second search across 90,000+ entries.

### Signed relay, EPG, and multiplexing
Streams are served through an HMAC-signed local relay (`data/relay-secret`, mode `0600`) that enforces concurrency caps, proxies HLS segments, and fails over to backup mirrors. Live Now/Next EPG is fetched on demand and rendered in your local timezone, and the XMLTV aggregator serves a unified guide to every client.

### Doc cleaner
Drop a messy playlist or paste raw URLs into **Doc Cleaner & Files** (or run `npm run scan:doc`) to produce a verified, playable-only `.m3u` or `.txt` under `doc/working/`.

### Auto-updater
Polls GitHub Releases on a configurable schedule, verifies `SHA256SUMS.txt`, and atomically updates the server, OLED UI, Kodi zip, and local Tauri binary without touching `data/` or `doc/`. System-installed desktop packages are upgraded through `pkexec` when possible, with a copyable fallback command otherwise.

---

## CLI scripts

| Command | Description |
| :--- | :--- |
| `npm start` | Start the Stremio / Xtream / Control Center server on `:7000` |
| `npm run build:ui` | Type-check and build the React/Vite UI into `ui/dist/` |
| `npm run dev:ui` | Vite dev server with hot reload proxying to `:7000` |
| `npm run build:desktop` | Build the UI and native Tauri 2 Linux binary |
| `npm run release:packages` | Build `.deb`, `.rpm`, `.pkg.tar.zst`, `.tar.zst`, Kodi `.zip`, and `SHA256SUMS.txt` |
| `npm run import:vod` | Benchmark portals and run a full VOD import |
| `npm run refresh:vod` | Incremental VOD refresh |
| `npm run scan:doc` | Verify a raw playlist into `doc/working/` |
| `npm run regen:doc` | Flatten verified active channels back into `doc/tv.txt` |
| `npm run build:kodi` | Repackage `kodi/muxcore-kodi-plugin.zip` |
| `npm run health` | Run system health checks (`data/health.json`) |
| `npm run services:install` | Install systemd user services and timers |
| `npm test` | Run all 143 backend tests across 26 files |
| `npm --prefix ui test` | Run all 22 Control Center UI tests |

---

## Configuration

Runtime settings can be changed live in **Settings Studio** (persisted to `data/settings.json`) or through environment variables. `.env` files are **not** loaded automatically. Defaults below are built-in values; the systemd unit installed by `npm run services:install` additionally sets `MIN_LIVE_HEIGHT=720` and `ENABLE_STREAM_RELAY=true`.

| Variable | Default | Description |
| :--- | :--- | :--- |
| `HOST` / `PORT` | `127.0.0.1` / `7000` | Bind address and HTTP port |
| `ADMIN_TOKEN` | *(empty)* | Optional bearer / `x-admin-token` secret for mutating APIs |
| `MIN_LIVE_HEIGHT` | `0` (`720` under systemd) | Minimum vertical resolution for active Live TV streams |
| `REQUIRE_VIDEO_STREAM` | `true` | Exclude audio-only streams from Live TV |
| `FILTER_PROMO_DIVIDERS` | `true` | Hide divider rows and promo banners |
| `FILTER_VOD_IN_LIVE_TV` | `true` | Exclude `.mp4` / `.mkv` VOD entries from Live TV |
| `ENABLE_STREAM_RELAY` | `false` (`true` under systemd) | Route playback through the signed failover relay |
| `RELAY_MAX_CONCURRENT` | `8` | Maximum simultaneous relay streams |
| `RELAY_PROXY_HLS_SEGMENTS` | `true` | Proxy HLS segments through the relay |
| `XTREAM_PREFER_HLS` | `true` | Prefer verified `.m3u8` siblings on Xtream Live |
| `ENABLE_EPG` | `true` | Enable live Now/Next EPG lookups |
| `VOD_MIN_SPEED_KBPS` | `350` | Minimum benchmark throughput for VOD portals |
| `HTTP_CONCURRENCY` | `10` | Parallel Stage 1–3 verification workers |
| `PLAYBACK_CONCURRENCY` | `3` | Parallel Stage 4 FFmpeg workers |
| `SMART_STARTUP_SCAN` | `true` | Skip the full startup scan when `doc/` is unchanged |
| `MUXCORE_ADDON_NAME` | `MuxCore` | Display name served to clients |
| `MUXCORE_UPDATE_REPO` | `GeneticxCln/stremio-doc-iptv-addon` | GitHub repository used by the auto-updater |

---

## Security & privacy

- **No credential leaks** — `data/` and `doc/*` (except `doc/README.md`) are git-ignored; portal URLs and stream credentials are masked in the UI and APIs.
- **SSRF protection with DNS pinning** — outbound probes reject loopback, RFC1918, link-local, CGNAT, cloud metadata IPs, and IPv6 bypass encodings, with redirect revalidation.
- **Strict route isolation** — wildcard CORS is limited to public Stremio protocol endpoints; `/api/*` enforces loopback access, same-origin checks, `Sec-Fetch-Site` validation, and optional `ADMIN_TOKEN`.
- **Allowlisted host controls** — systemd actions accept only the project units and `start|stop|restart`; external playback accepts only `mpv` or `vlc` by internal stream id.
- **Safe media probing** — thumbnails are downloaded through the SSRF-protected client and handed to FFmpeg from a private temp directory with a restricted protocol whitelist.

---

## Testing

```bash
npm test              # backend, API and integration suites
npm --prefix ui test  # Control Center UI interaction tests
npm run acceptance:ci # end-to-end acceptance harness (23 checks)
```

The backend suite covers SSRF and DNS pinning, 4-stage verification, the signed relay, stream multiplexing, FFmpeg web-remux safety, thumbnail validation, HDHomeRun emulation, XMLTV aggregation, SQLite FTS5 indexing and sorting, Stremio protocol contracts, the local Xtream API, doc regeneration, dashboard security, the SHA-256 verified updater, and all Control Center routes. The UI suite drives the real app shell, player, settings, guide, VOD, and Live TV views, including shortcuts, dialog layering, SSE stability, and server-side filtering.

---

## License

MIT
