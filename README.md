# Stremio `doc/` IPTV Addon

Turn any local folder of IPTV playlists or links into a fast, reliable, self-hosted **Stremio** addon.

Drop your `.m3u`, `.m3u8`, `.txt`, `.md`, `.csv`, or `.docx` files into `doc/`, run the server, and this addon automatically:

- **Checks every link** before showing it in Stremio (HTTP reachability → playlist validation → media check → real `ffprobe`/`ffmpeg` playback check).
- **Hides broken links** and keeps working backup streams if a provider briefly goes offline.
- **Groups duplicate channels** so you get backup mirrors in one place instead of clutter.
- **Adds Movies, TV Shows & NSFW catalogs** from your Xtream portals (optional).
- **Gives you a local web dashboard** to watch scan progress, provider health, and channel counts.

![Telemetry dashboard](docs/dashboard.png)

---

## Requirements

- **Node.js `22.5+`** (uses Node's built-in SQLite)
- **`ffmpeg` and `ffprobe`** installed on your `PATH` (for playback verification)

---

## Quick Start (3 Minutes)

### 1. Install dependencies

```bash
npm install
```

### 2. Add your links to `doc/`

Put one or more files into the `doc/` folder:

- Standard M3U playlists (`.m3u` / `.m3u8`)
- Plain text or Markdown files (`.txt` / `.md`) with bare URLs, `Channel Name | https://...`, or `Group | Channel Name | https://...`
- Spreadsheets exported as `.csv`
- Word documents (`.docx`) with links or hyperlinks

*(Remote M3U playlist URLs and Xtream `get.php` / `player_api.php` URLs inside `doc/` are expanded automatically.)*

### 3. Start the server

```bash
npm start
```

### 4. Install in Stremio

1. Open **Stremio** → **Addons** → **+ Add Addon**
2. Paste: `http://127.0.0.1:7000/manifest.json`
3. Open `http://127.0.0.1:7000/` in your browser to view the live status dashboard.

> **Tip:** The server starts immediately using your saved database and verifies `doc/` in the background. Whenever you edit files in `doc/`, it automatically re-scans.

---

## Optional: Movies, TV Shows & NSFW (Xtream VOD)

If you have Xtream portals with Movies or TV Shows:

1. Create `data/portals.txt` and add one credentialed Xtream URL per line (e.g. `https://host/get.php?username=...&password=...`).
2. Import the catalog:

```bash
npm run import:vod
```

This builds `data/vod-cache.json` (private, `600` permissions) and unlocks **Movies**, **TV Shows**, **NSFW Movies**, and **NSFW TV Shows** catalogs in Stremio.

To merge new movies/shows later **without restarting the server**:

```bash
npm run refresh:vod
```

Existing entries are kept, new titles are merged in, and the running server hot-reloads the file automatically.

---

## Optional: Watch From Another Device (Public HTTPS Tunnel)

Stremio on a TV, phone, or web browser cannot reach `127.0.0.1`. You can expose **only** the Stremio endpoints through a private secret path using a free SSH tunnel ([srv.us](https://srv.us/)):

1. Generate a local tunnel key and secret once (kept privately in `data/`):

```bash
ssh-keygen -t ed25519 -N "" -f data/tunnel-key
openssl rand -hex 16 > data/tunnel-secret
chmod 600 data/tunnel-secret
```

2. Run the secret proxy and tunnel:

```bash
node scripts/secret-proxy.js
npm run tunnel
```

3. Read your Stremio install URL from `data/tunnel-manifest-url.txt` and paste it into Stremio on any device.

- The secret proxy only forwards `/manifest.json`, `/catalog/*`, `/meta/*`, and `/stream/*`—your dashboard and `/api/*` endpoints stay local.
- Keep `data/tunnel-key` and `data/tunnel-secret` safe; deleting the key changes your hostname.

---

## Optional: Auto-Start on Linux (`systemd`)

To run the addon, secret proxy, tunnel, health checks (every 2 min), and VOD refreshes (every 6 hours) automatically in the background—no root required:

```bash
npm run services:install
```

Useful commands after installing:

```bash
systemctl --user status stremio-doc-addon stremio-doc-proxy stremio-doc-tunnel
systemctl --user list-timers | grep stremio-doc-
journalctl --user -u stremio-doc-addon -f
npm run health
```

---

## How Link Verification Works

Every link goes through 4 stages before Stremio sees it:

1. **Reachable** — Connects through an SSRF-safe, DNS-pinned HTTP client (blocks loopback/private/cloud-metadata IPs and re-checks redirects) and rejects HTML/JSON error pages.
2. **Valid Playlist** — Distinguishes IPTV channel lists (expanded for their channels, never served directly as a stream) from HLS master/media playlists.
3. **Valid Media** — Verifies real media bytes (multi-packet MPEG-TS sync or container magic bytes).
4. **Playable** — Downloads a small bounded sample and runs local `ffprobe` + `ffmpeg` decode checks (`-protocol_whitelist file,pipe` so subprocesses never touch the network).

**Outage protection:** If a large share of your previously working channels fail at once (e.g. internet hiccup or provider outage), a circuit breaker preserves your last-known-good catalog instead of wiping it. Channels that temporarily fail also stay active during a configurable grace window.

---

## Flattening `doc/tv.txt`

By default (`AUTO_REGENERATE_DOC=true`), after each successful scan the server writes a clean, flattened `doc/tv.txt` containing only your verified playable streams (with custom headers and channel metadata preserved) and backs up the previous file to `data/backups/`.

You can also run it manually:

```bash
npm run regen:doc -- --dry-run          # Preview counts without writing
npm run regen:doc                       # Keep all playable backup mirrors
npm run regen:doc -- --one-per-channel  # Keep only the best stream per channel
```

> **Note:** If you want to keep remote portal URLs inside `doc/` instead of replacing them with flattened direct stream URLs, set `AUTO_REGENERATE_DOC=false`.

---

## Common Settings (Environment Variables)

All settings are optional and have safe defaults:

| Variable | Default | What it does |
| :--- | :--- | :--- |
| `HOST` / `PORT` | `127.0.0.1` / `7000` | Bind address and port. Keep `127.0.0.1` unless you set `ADMIN_TOKEN`. |
| `ADMIN_TOKEN` | *(empty)* | Password required for `POST /api/refresh` and any non-loopback dashboard access. |
| `TRUSTED_PRIVATE_CIDRS` | *(empty)* | Comma-separated LAN ranges allowed for local IPTV tuners (e.g. `192.168.1.0/24`). |
| `GROUPING_MODE` | `tvg-id` | How mirrors are grouped: `tvg-id` (safe default), `none` (1 channel per URL), or `fuzzy-name`. |
| `EXPAND_REMOTE_M3U` | `true` | Expand remote IPTV M3U playlists found in `doc/`. |
| `REMOTE_M3U_MAX_CHANNELS` | `5000` | Max total channels extracted from remote playlists per scan. |
| `REMOTE_M3U_MAX_BYTES` | `524288` | Max bytes read per remote M3U playlist (up to 10 MB). |
| `XTREAM_JSON_API` | `true` | Use Xtream `player_api.php` JSON for live channels (falls back to M3U if needed). |
| `XTREAM_API_MAX_BYTES` | `16777216` | Max bytes read per Xtream JSON API response (16 MB default). |
| `HTTP_CONCURRENCY` / `HTTP_PER_HOST` | `10` / `2` | Parallel HTTP checks globally / per host. |
| `PLAYBACK_CONCURRENCY` / `PLAYBACK_PER_HOST` | `3` / `1` | Parallel `ffmpeg` checks globally / per host. |
| `AUTO_REGENERATE_DOC` | `true` | Rewrite `doc/tv.txt` with verified streams after each committed scan. |
| `REMOVED_FROM_DOC_POLICY` | `grace` | Keep removed channels during grace window (`grace`) or drop immediately (`immediate`). |
| `MAX_CONSECUTIVE_FAILS` / `GRACE_WINDOW_MINUTES` | `2` / `120` | Failures and grace minutes required before deactivating a previously working channel. |
| `SCAN_INTERVAL_MINUTES` | `60` | How often to re-check links in the background (`0` disables scheduled scans). |
| `SKIP_STARTUP_SCAN` | `false` | Set `true` to skip the initial scan when the server boots. |
| `VOD_WATCH_CACHE` | `true` | Automatically hot-reload `data/vod-cache.json` after `npm run refresh:vod`. |

---

## Testing

Run the unit and regression test suite:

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

- Keep `data/` and `doc/` private—both are git-ignored because they contain stream URLs, portal credentials, and tunnel keys.
- Never commit `data/portals.txt`, `data/vod-cache.json`, `data/tunnel-key`, or `data/tunnel-secret`.
- If you bind `HOST=0.0.0.0`, always set `ADMIN_TOKEN` so dashboard APIs and manual scan triggers require authentication.
