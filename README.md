# Stremio `doc/` M3U IPTV Addon

A self-hosted Stremio IPTV addon that ingests links from a local `doc/` folder (`.m3u`, `.m3u8`, `.txt`, `.md`, `.csv`, `.docx`), validates every link through an **SSRF-protected 4-stage pipeline** up to point-in-time `ffprobe` + bounded `ffmpeg` decode, persists channels and verification history in **SQLite (`node:sqlite`, WAL mode)**, preserves last-known-good sources across provider outages, and exposes Stremio live TV, movie, and series catalogs plus a localhost telemetry dashboard.

## Requirements

- **Node.js** `>= 22.5` (tested on Node v26 with built-in `node:sqlite`)
- **`ffprobe`** and **`ffmpeg`** on `PATH` (for Stage 4 playback verification)

## Quick Start

```bash
npm install
# Drop your link file(s) into doc/ (e.g. doc/channels.m3u, doc/links.txt, or doc/list.docx)
npm start

# Optional: import movies/series from credentialed Xtream portals in data/portals.txt
npm run import:vod
```

- **Stremio Manifest URL:** `http://127.0.0.1:7000/manifest.json`
- **Local Telemetry Dashboard:** `http://127.0.0.1:7000/`

## Stable Public Tunnel

When Stremio is running on another device or browser and cannot reach loopback, expose the addon through a stable HTTPS URL:

```bash
npm run tunnel
```

The supervisor uses the [srv.us](https://srv.us/) SSH tunnel with a local Ed25519 key (`data/tunnel-key`). The hostname is derived from that key, so it stays the same across SSH reconnects; the supervisor reconnects automatically if the connection drops. No account or tunnel client is required. The manifest URL is written to `data/tunnel-manifest-url.txt` (mode `600`) and is the URL to install in Stremio.

`srv.us` forwards to the owner-only secret proxy on `127.0.0.1:7100`, which only exposes `manifest.json`, `catalog/*`, `meta/*`, and `stream/*` under the secret path. Keep `data/tunnel-key` and `data/tunnel-secret` private and backed up: deleting the key changes the stable hostname. The tunnel is a free shared service with no uptime guarantee.

### Auto-start and scheduling

Install the user systemd units once:

```bash
npm run services:install
```

This enables the addon server, secret proxy, stable tunnel, a health timer, and a VOD refresh timer. Linger is enabled so the user manager starts them at boot without logging in; no root is required. Useful commands:

```bash
systemctl --user status stremio-doc-addon stremio-doc-proxy stremio-doc-tunnel
systemctl --user list-timers | grep stremio-doc-
journalctl --user -u stremio-doc-addon -f
npm run health
```

The health timer runs every 2 minutes, writes `data/health.json`, and marks `stremio-doc-health.service` failed if the server, proxy, or public tunnel is down. The scheduled VOD refresh runs every 6 hours, merges new movies/series, and writes `data/vod-refresh-report.json` with the newly added items; the server hot-reloads the cache.

## Dashboard

The dashboard shows the verification funnel, recent scans, host telemetry, and a per-provider breakdown. **Providers by Active Channels** lists every stream host with its distinct active channel count and active stream count, plus an Active Providers KPI. Per-host counts can add up to more than the global channel count when a channel has mirrors on several hosts.

**Expansion Diagnostics** summarizes the latest scan's remote-playlist expansion: the configured channel budget, distinct child URLs actually seen, how many were extracted, how many were skipped, capped/truncated playlist counts, and whether expansion completed. It also lists the playlists that hit the adaptive parse or byte cap and warns when unique entries seen exceed twice the configured budget.

![Telemetry dashboard showing the Providers by Active Channels table](docs/dashboard.png)

## How Verification Works

1. **SSRF & DNS Pinning Boundary:** Every outbound fetch permits only `http:`/`https:`, blocks loopback/RFC1918/link-local/CGNAT/cloud metadata IPs (including IPv4-mapped IPv6), manually revalidates every redirect hop, and pins the validated IP on outbound sockets. Stage 4 downloads a bounded sample through this exact Node client and runs `ffprobe`/`ffmpeg` strictly on the local sample with `-protocol_whitelist file,pipe` so subprocesses can never open network sockets or resolve DNS independently.
2. **4-Stage Progression** (orthogonal to `source_type`: `direct_media | hls | iptv_playlist`):
   - `reachable`: 2xx non-HTML response.
   - `valid_playlist`: Explicitly separates **IPTV M3U** (optionally expanded with independent byte/channel/depth/time limits, never served as a playable stream itself), **HLS master**, and **HLS media** playlists.
   - `valid_media`: Multi-packet 188-byte MPEG-TS `0x47` sync check (≥3 consecutive packets) or combined container magic + `Content-Type` validation.
   - `playable`: `ffprobe` exits `0` with ≥1 video/audio stream **and** `ffmpeg` decodes the bounded sample cleanly with exit `0` and no timeout/signal. Timestamped as point-in-time verification (`playable_verified_at`).
3. **Two-Phase Logically Transactional Scans:** Observations batch-write to `scan_results` (`UNIQUE(scan_id, source_id)`) without deactivating active sources mid-scan. Phase B atomically transitions `running -> evaluating -> committed | degraded_preserved` (with a circuit breaker protecting last-known-good channels on widespread outages and startup recovery marking crashed scans as `interrupted`).

## Key Environment Variables

| Variable | Default | Description |
| :--- | :--- | :--- |
| `HOST` / `PORT` | `127.0.0.1` / `7000` | Server bind address (keep `127.0.0.1` unless protected with `ADMIN_TOKEN`) |
| `ADMIN_TOKEN` | *(empty)* | Required `Bearer` / `X-Admin-Token` for `POST /api/refresh` |
| `TRUSTED_PRIVATE_CIDRS` | *(empty)* | Comma-separated opt-in CIDRs for trusted LAN IPTV tuners (e.g. `192.168.1.0/24`) |
| `GROUPING_MODE` | `tvg-id` | `tvg-id` (safe default; exact name fallback), `none` (1:1), or `fuzzy-name` (opt-in) |
| `HTTP_CONCURRENCY` / `HTTP_PER_HOST` | `10` / `2` | Conservative Stage 1–3 concurrency limits |
| `PLAYBACK_CONCURRENCY` / `PLAYBACK_PER_HOST` | `3` / `1` | Stage 4 subprocess & single-connection provider caps |
| `EXPAND_REMOTE_M3U` | `true` | Round-robin expand remote IPTV M3U playlists (capped at `512 KB`, depth `3`, `15s`; parsing bounded to ~2× fair share) |
| `REMOTE_M3U_MAX_CHANNELS` | `5000` | Global ceiling for expanded remote-playlist channels per scan |
| `XTREAM_JSON_API` | `true` | Xtream `player_api.php` JSON ingestion for credentialed `get.php` / `player_api.php` sources (set `false` to disable); falls back to the M3U playlist when the API fails |
| `VOD_REQUEST_TIMEOUT_MS` / `VOD_IMPORT_CONCURRENCY` | `30000` / `3` | Timeout and portal-import parallelism for the Xtream movie/series import |
| `VOD_WATCH_CACHE` | `true` | Hot-reload `data/vod-cache.json` when `npm run refresh:vod` atomically replaces it |
| `SKIP_STARTUP_SCAN` | `false` | Set `true` to start the server without triggering the initial live-channel scan |
| `REMOTE_M3U_MAX_CHANNELS_PER_PLAYLIST` | `0` | `0` = adaptive round-robin fair share (small playlist sets can use the full budget); positive = hard per-playlist ceiling |
| `REMOVED_FROM_DOC_POLICY` | `grace` | `grace` (keep active within grace window) or `immediate` |
| `AUTO_REGENERATE_DOC` | `true` | Rewrite `doc/tv.txt` from active playable streams after every committed scan; set `false` to keep the doc untouched |
| `MAX_CONSECUTIVE_FAILS` / `GRACE_WINDOW_MINUTES` | `2` / `120` | Deactivation grace thresholds |

> Remote playlist parsing is bounded to roughly twice the fair share (estimated from known/likely playlist URLs), so a doc with many large playlists does not retain every entry in memory.

### Sizing `REMOTE_M3U_MAX_CHANNELS`

The budget is a global per-scan ceiling, and the parser independently applies an adaptive per-playlist limit of roughly `min(budget, 2 × ceil(budget / playlistCount))`. A playlist with `E` entries is only fully parsed when `budget ≥ playlistCount × ceil(E / 2)`, and the global budget must also cover every distinct child you want to extract. A positive `REMOTE_M3U_MAX_CHANNELS_PER_PLAYLIST` caps selection but does **not** raise the adaptive parse limit.

Measured against this project's 105-playlist `doc/`:

| Budget | Adaptive per-playlist parse cap | URLs tested | Playable | Runtime |
| --- | --- | --- | --- | --- |
| `1000` | ≈20 | 1,449 | 363 | 13 min |
| `5000` | ≈100 | 5,638 | 1,319 | 66 min |
| `~6,000,000` (estimated full parse) | 114,110 | ~2.9M unique | — | ~3 weeks at 1.4–1.9 links/s |

The measured set contained **3,068,857 entries (2,902,088 unique)** across 105 playlists, with a largest playlist of **114,110 entries**. 58 playlists were still truncated at a 10 MB byte cap, so these are lower bounds. For scale, full parsing of the largest playlist needs `105 × ceil(114,110 / 2) ≈ 5.99M`; the 5,000 budget instead extracts a bounded sample of roughly 48 children per playlist.

Practical guidance:

- Start at `5000` for a broad but bounded scan; expect roughly 5,000–6,000 tested URLs and about an hour at default concurrency.
- Estimate runtime as `extracted children ÷ measured links per second` (1.4–1.9 links/s here at default concurrency). The dashboard's **Expansion Diagnostics** card reports the actual unique-seen and extracted counts for the latest scan.
- Raise `REMOTE_M3U_MAX_BYTES` (maximum 10 MB) if playlists are byte-truncated; the 512 KB default limits completeness regardless of channel budget.
- Treat exhaustive expansion as a deliberate multi-day job rather than an interactive scan.

> Xtream sources are enumerated via `get_live_streams` and `get_live_categories`; stream URLs use `direct_source` when present or the standard `/live/<user>/<pass>/<id>.<ts|m3u8>` path. The JSON API is enabled by default (`XTREAM_JSON_API=false` disables it) and the existing M3U expansion remains the fallback.

## Movies, TV Shows & NSFW

`npm run import:vod` reads one credentialed Xtream portal URL per line from `data/portals.txt`, imports `get_vod_streams`, `get_series`, and their categories, deduplicates by title/year, and atomically writes `data/vod-cache.json` with owner-only (`600`) permissions. The cache contains portal URLs with credentials, so keep it in ignored `data/` and never commit it.

The addon exposes **Movies**, **TV Shows**, **NSFW Movies**, and **NSFW TV Shows** catalogs. NSFW catalogs are populated by matching adult terms in categories, names, and genres; they are not a substitute for provider-side access controls. Series episodes are fetched lazily from `get_series_info` and cached in memory for 10 minutes.

### Refreshing without a restart

Xtream has no delta endpoint, so a refresh still reads each portal's current catalogs; the difference is that it **merges** the results into the existing cache instead of replacing it. Run:

```bash
npm run refresh:vod
```

New movies/series are added, existing entries and portals with temporary failures are preserved, and the server's cache watcher hot-reloads the atomically replaced file. No server restart is needed. Set `VOD_WATCH_CACHE=false` to disable hot reload.

## Regenerating a Flattened `doc/tv.txt`

With `AUTO_REGENERATE_DOC=true` (the default), the server rebuilds `doc/tv.txt` after every committed scan. The doc watcher ignores the server's own write so regeneration does not trigger another scan.

To rebuild manually:

```bash
npm run regen:doc -- --dry-run
npm run regen:doc
npm run regen:doc -- --one-per-channel
```

By default every playable backup URL is kept. `--one-per-channel` keeps only the highest-resolution, lowest-latency URL for each channel.

The regenerator uses the latest `committed` scan (ignoring newer interrupted/failed rows) and refuses to run while a scan is active. It exports only active playable individual streams tied to the current doc, excludes portal-style URLs, preserves channel metadata, and backs up the previous file under `data/backups/`. It prints counts and paths only — never stream URLs or credentials.

> Because automatic regeneration writes direct stream URLs, the first committed scan of a portal-based `doc/` will replace those portal entries with the flattened playlist. Set `AUTO_REGENERATE_DOC=false` if you want to keep portal expansion as the doc's source.

## Tests

```bash
npm test
```

## Final Acceptance Checklist (Actual Stremio Desktop Client)

Run the self-contained local acceptance harness (generates temporary FFmpeg 720p HLS, 360p MPEG-TS, >100-channel catalog, grouped mirrors, duplicate names, broken links, header-gated fixtures, and a credentialed Xtream portal without touching your real `doc/` or `data/`):

```bash
npm run acceptance       # stays running for the manual Stremio checklist
npm run acceptance:ci    # exits 0/1 after the automated assertions
```

The `acceptance` harness waits for the startup scan, runs automated assertions for catalog pagination, genres, multi-page search, grouped mirrors, proxy headers, nested remote playlists, Xtream JSON API ingestion (including proving `get.php` was bypassed), dashboard provider breakdowns, and CORS, then stays running for the manual Stremio checklist. `acceptance:ci` runs the same scan and assertions and exits with status `0` (pass) or `1` (fail). Automated endpoint tests are only the baseline. Before considering deployment complete, test with the actual **Stremio Desktop** client pointed at `http://127.0.0.1:7000/manifest.json`:

- [ ] **Addon installation:** Installs cleanly from manifest URL without schema or CORS errors.
- [ ] **Catalog browsing (>100 channels):** TV catalog loads with `square` logos, genre dropdown filters accurately (and behaves cleanly when empty), duplicate channel names render distinct items, and scrolling past 100 items paginates cleanly.
- [ ] **Search:** Global search returns matching channels across pages.
- [ ] **Channel metadata:** Detail view shows title, logo, genre, and point-in-time verification summary (including channels retained during grace period after removal from `doc/`).
- [ ] **Stream selection:** Grouped channels display each source's preserved original `raw_name`, resolution, and latency.
- [ ] **Playback:** Both HLS (`.m3u8`) and direct MPEG-TS (`.ts`) streams play cleanly.
- [ ] **Custom HTTP headers (observed client test):** Test a header-gated fixture returning `behaviorHints.proxyHeaders` + `notWebReady: true` to observe whether your Stremio Desktop client forwards the required headers. If it does not, decide explicitly whether an opt-in local stream proxy is needed rather than adding one silently.
