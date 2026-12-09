# Changelog

All notable changes to this project.

## [3.0.2] — 2026-12-09

### Fixed

- **Desktop startup:** The Control Center now repairs stale systemd user units before starting the backend. When the checkout is moved/renamed or the `doc-iptv-node` shim disappears, units pointing at the old `WorkingDirectory`/`ExecStart` are rewritten to the detected project root and `node` binary, followed by `systemctl --user daemon-reload`. This also runs before the boot splash's **Retry Connection** restart. Healthy units are left untouched.
- **Startup diagnostics:** A failed launch no longer shows only `Server did not start listening on 127.0.0.1:7000 within 12s`. The boot splash now includes the unit's `systemctl --user show` state (`Result`, `ExecMainStatus`, `SubState`) and the relevant `journalctl` cause (for example `Failed at step CHDIR …: No such file or directory`), and `systemctl start/restart` failures include their stderr.

### Tests

- Added 15 desktop Rust tests (`npm run test:desktop`, now wired into the Tauri CI job) covering unit parsing, stale-unit detection and repair against a temporary unit directory, and the startup failure-message path.

## [3.0.1] — 2026-12-09

### Changed

- **Docs:** Refreshed every `docs/` screenshot (dashboard, analytics, Live TV, clients hub, services & logs, settings studio) and documented the prebuilt server bundle install path in the README.
- **Desktop package naming:** Tauri `productName` is now `muxcore-control-center`, so the generated `.deb` package, `.rpm` package, desktop entry file (`muxcore-control-center.desktop`), icon, and `/usr/bin/muxcore-control-center` all match the release asset names and the updater's package detection. A custom desktop template keeps the launcher/application label **MuxCore Control Center**. Previously the package was `mux-core-control-center` with a `MuxCore Control Center.desktop` entry.

### Fixed

- **Release repository:** The auto-updater default (`DEFAULT_REPO`, `MUXCORE_UPDATE_REPO` fallback), Settings Studio's displayed repository, README badges/clone/release links, Kodi add-on `source`/`website`, and the Arch `PKGBUILD` URL now point at the renamed repository `GeneticxCln/muxcore`. The previous `GeneticxCln/MuxCore` default does not exist, so release checks returned HTTP 404 unless `MUXCORE_UPDATE_REPO` was set explicitly.

## [3.0.0] — 2026-12-09

### Changed

- **Rebrand:** The project is now **MuxCore**. Product names, desktop title, package names, Kodi add-on display name, documentation, and release artifacts use MuxCore branding. Version is aligned to 3.0.0 across backend, UI, Tauri, Rust crate, and changelog.
- **Compatibility:** Stremio protocol endpoints, addon id (`local.doc.iptv.addon`), catalog ids, channel/VOD id prefixes, Kodi plugin id, database filenames, localStorage keys, Tauri identifier, and legacy systemd unit filenames are unchanged. `muxcore-*.service` aliases and dual-name updater detection keep existing installs working. `MUXCORE_ADDON_NAME` and `MUXCORE_UPDATE_REPO` override the legacy `ADDON_NAME` / `UPDATE_REPO` variables.
- **Updater:** New default repository `GeneticxCln/MuxCore`; both legacy and new release asset names are accepted during the transition.

### Fixed

- Sanitized HTTP error responses so malformed JSON and uncaught route errors no longer leak stack traces or absolute filesystem paths.
- Strict boolean parsing in the settings API (`"false"` / `"0"` no longer become `true`).
- Updater no longer stays locked forever when temporary directory creation fails.
- Desktop UI uses the configured backend port after Tauri navigation instead of hardcoding 7000.
- VOD decade filter no longer triggers an endless `/api/vod/browse` request loop.
- Acceptance harness is now run in CI and release verification.
- Desktop release build: `ui/src-tauri/src/main.rs` calls the renamed `muxcore_control_center_lib` crate, and the portable Tauri binary plus Arch package now build as `muxcore-control-center`.
- Kodi add-on: `addon.xml` gains MuxCore source/website/news metadata, and the distributable zip is now `muxcore-kodi-plugin.zip` (internal `plugin.video.doc.iptv/` folder unchanged).

### Tests

- Added rebrand identity/compatibility coverage and regression tests for the fixes above. Backend 143 tests across 26 files, UI 22 tests, acceptance harness 23 checks.

## [2.5.0] — 2026-12-09

### Added

- **Shared Metadata & Taxonomy Engine (`src/metadata/classifier.js`):** Deterministic extraction of canonical Country (ISO-2 + name + flag), Language, Canonical Genre / Category (with multilingual provider label normalization), Quality (`4K`, `1080p`, `720p`, `SD`), normalized `addedAt` Unix epoch, release Year, and Popularity Score across both Live TV and VOD.
- **Live TV FTS5 & Facet Indexing (`src/parsers/m3uParser.js`, `src/db/database.js`, `src/db/repository.js`):** Preserves `tvg-country` and `tvg-language`, adds indexed `country`, `language`, `category`, and O(log N) rowid-backed `channels_fts` (with automatic backfill on startup), plus server-side filtering (`country`, `language`, `category`, `quality`), server-side sorting (`popular`, `quality`, `latency`, `newest`, `alpha`), and `getChannelFacets()`.
- **VOD SQLite v3 Multi-Genre & Server-Side Sorting (`src/vod/vodStore.js`, `scripts/import-vod.js`):** Auto-upgrades `vod-index.sqlite` to schema v3 with `vod_item_genres` (multi-genre support) and composite indexes on `popularity_score`, `added_at`, `rating`, `year`, `country`, `language`, and `quality`; enables sub-10ms server-side sorting (`popular`, `newest`, `rating`, `year`, `alpha`) combinable with FTS5 search and multi-facet filtering.
- **Curated Stremio & Kodi Catalogs (`src/server/stremioRoutes.js`, `kodi/plugin.video.doc.iptv/default.py`):** Exposes 15 Stremio catalogs (`Popular`, `New & Recently Added`, `By Country`, `By Language` for Movies, TV Shows, and Live TV + `imdbRating` on previews) and adds matching browse menus to the Kodi add-on (`v1.2.0`).
- **Control Center Discovery UI (`ui/src/views/VodView.tsx`, `LiveTvView.tsx`, `GuideView.tsx`):** Replaces single-page JS sorting with true server-side sorting, adds quick discovery presets (`Popular`, `Recently Added`, `New Releases`, `Top Rated 7.5+`, `4K UHD`), live-count facet dropdowns (`Genre`, `Country`, `Language`, `Year / Decade`, `Min Rating`, `Quality`), Clear Filters, and Country/Language/`4K`/`NEW` badges.

### Tests

- Added 5 backend integration tests in `test/indexingAndOrganization.test.js` (133 total backend tests across 24 files) and 2 UI interaction tests in `ui/src/App.test.tsx` (18 total UI tests — 151 total automated tests).

## [2.4.4] — 2026-12-09

### Fixed

- **Auto-Updater Dual Version Detection:** `AutoUpdater` now tracks both `serverVersion` (`package.json`) and the installed desktop app version (compiled Tauri binary via `get_desktop_version` IPC + system package via `pacman -Q` / `dpkg-query` / `rpm -q`). Checking for updates no longer falsely reports *"Up to Date"* when the server is current while the desktop binary/package is behind the latest GitHub Release.
- **System Desktop Package Auto-Upgrade:** When `/usr/bin/doc-iptv-control-center` is managed by `pacman`, `apt`, or `dnf`, `applyUpdate()` downloads and SHA-256 verifies the matching `.pkg.tar.zst` / `.deb` / `.rpm` into `data/updates/` and upgrades it via `pkexec` (Polkit prompt). If `pkexec` is unavailable or cancelled, `desktopUpdateAvailable` stays true and Settings displays a 1-click copyable install command instead of silently claiming success.
- **Control Center UI Auto-Reload & Version Badges:** Settings Studio now displays separate `Server: v...` and `Desktop: v...` badges, a desktop-restart notice after upgrading the native binary, and automatically reloads the UI once the backend finishes restarting after an update.
- **Web-Remux Startup Order:** `WebRemuxManager` checks `procClosed` / session ownership before accepting a written `index.m3u8` so an FFmpeg process that exits during startup cannot resolve with dead segment URLs.

### Tests

- Added 2 backend updater tests in `test/updater.test.js` (128 total backend tests across 23 files) and 1 UI test in `ui/src/App.test.tsx` (16 total UI tests — 144 total automated tests).

## [2.4.3] — 2026-12-09

### Fixed

- **Thumbnail Binary Validation:** Fixed `detectMediaContainer(sample)` truthiness bug in `src/checker/thumbnailService.js` (`!detectMediaContainer(sample).valid`) so TOCTOU non-media payloads (e.g. `ffconcat` manifests) are reliably rejected before reaching FFmpeg.
- **Web-Remux HLS Under Default Config:** Tagged loopback `?forceRelay=1` HLS segment tokens (`lb: 1`), forced segment proxying on during loopback Web-Remux regardless of `relayProxyHlsSegments`, and authorized loopback-verified `k === 'seg'` + `lb === 1` tokens on `/play/:token` even when global `ENABLE_STREAM_RELAY=false`.
- **Web-Remux Protocol Whitelist & Error Reporting:** Restricted FFmpeg input `-protocol_whitelist` strictly to `http,tcp,crypto` (removing unneeded `file,pipe` from input demuxers) and called `finish(err)` before `this.stop(key)` so real FFmpeg stderr, spawn, and timeout errors are preserved.
- **Secret Proxy Header Sanitization:** `scripts/secret-proxy.js` now ignores client-supplied `x-forwarded-host`/`x-forwarded-proto` completely, validates `Host` against strict hostname syntax, and derives `https`/`http` safely before proxying to loopback.
- **VOD Refresh Pruning:** `scripts/import-vod.js --refresh` now prunes stale cached catalogs/credentials cleanly even when the last configured portal is removed from `data/portals.txt`.
- **Desktop & Kodi (`v1.1.4`):** Tauri tray **Restart Server** now also restarts enabled companion services (`start_optional_services()`); Kodi `pick_live_mirror()` returns immediately on offline/401 errors instead of firing a duplicate fallback request.
- **Control Center UI:** Memoized `handleOpenSeries` in `App.tsx` so SSE ticks never cancel or re-fire `CommandPalette` searches; normalized integer comparisons in `SettingsView` so editing a numeric field back to its saved value does not leave the form dirty or persist untouched overrides; gated `GuideView` Program Detail Modal `epgNow` so upcoming/past shows are never labeled `NOW`.

### Tests

- Added 5 backend regression tests in `test/auditV243Regressions.test.js` (126 total backend tests across 23 files) and 3 UI regression tests in `ui/src/App.test.tsx` (15 total UI tests — 141 total automated tests).

## [2.4.2] — 2026-12-09

### Fixed

- **Web-Remux Preview:** `WebRemuxManager.ensureSession()` now registers the session before its initial synchronous poll (previously failing deterministically with `502 FFmpeg exited (null)` and leaking child processes), cleans up on rejection, enforces `-protocol_whitelist http,tcp,crypto,file,pipe`, and routes `/api/preview/hls/:sourceId/index.m3u8` through loopback-forced SSRF-validated relay even when `ENABLE_STREAM_RELAY=false`.
- **Stream Relay & Multiplexing:** Excluded `.m3u8` HLS playlists from `MultiplexHub` and included the resolved primary URL in `hubKey` so raw `.ts` hubs never hijack `.m3u8` requests; cross-origin HLS segments (`payload.k === 'seg'`) now strip sensitive headers via `headersForOrigin()`.
- **Thumbnail Capture Hardening:** Requires `valid_media`/`playable` probe stage and binary container verification (`detectMediaContainer`), strips cross-origin auth headers on HLS segments, uses private `fs.mkdtempSync()` directories, and kills in-flight FFmpeg children cleanly on server shutdown.
- **XMLTV, Database & Settings:** `buildXmltvDocument()` queries active channel keys via `queryEpgForKeys()` instead of truncating across the full `epg_programs` table; `getActiveSourcesForExport()` and `getSummaryCounts()` now respect hidden groups and `minLiveHeight`; `hasEpg` uses `json_each(?)` with no SQLite parameter cap; `GET /api/channels` supports exact `channelId` lookup; `PUT /api/settings` validates atomically before mutating config; `loadConfig()` coerces/clamps `data/settings.json` overrides on boot; `vodImportChild` is terminated on shutdown.
- **Xtream, Exports & Doc Cleaner:** Loopback-gated `x-forwarded-proto` and derived HTTPS port `443` in `/player_api.php`; aligned `stripExt`/`extractContainerExt` to 1–8 char extensions; neutralized spreadsheet formula injection in `/api/export/csv`; rejected dotfiles and `README.md` in `scan-to-working` when `saveInputToDoc: true`; stripped leading dots in `buildWorkingDocFilename()`.
- **Desktop (Tauri 2):** `start_optional_services()` checks `systemctl --user is-enabled`, starts enabled companion units non-blockingly (`--no-block`), and runs *after* `navigate_to_backend()` so local installs never hang or crash-loop unconfigured proxy/tunnel units; `restart_backend` runs off the GTK main thread via `spawn_blocking` and `boot.html` resets error/progress UI while retrying; `close_to_tray` only hides the window when a system tray icon was actually created.
- **Scripts, Systemd, Kodi (v1.1.3) & CI:** Guarded `stremio-doc-vod-refresh.service` with `ConditionPathExists`/`ConditionFileNotEmpty` and clean exit on empty portals; pruned deleted portals during `import-vod.js --refresh`; isolated `DATA_DIR` in `acceptance-fixture.js`; fixed `health-check.js` skipped formatting and port discovery; stripped spoofing/privileged headers in `secret-proxy.js`; fixed prerelease `.rpm` lookup in `build-release-packages.sh`; validated CLI flags in `scan-doc.js`; made `build-kodi-zip.js` deterministic; updated Kodi addon to `1.1.3` (exact `channelId` mirror lookup, clean `HH:MM` EPG times, aligned `page_size`, safer legacy metadata fallback, NSFW toggle visibility when offline); added `npm --prefix ui test` to `release.yml` and `cache-dependency-path` across CI/Release workflows.
- **Control Center UI:** Remounts the active tab when `ADMIN_TOKEN` or server URL is saved; synchronously scopes `HlsPreviewModal` mirror ID and `remuxMode` per target to eliminate cross-kind Render-1 requests; blocks all player hotkeys/Escape while top-layer dialogs are open; raises mobile drawer above docked mini-player (`z-[55]`) and offsets toasts only when docked; adds stale-request guards (`loadReqIdRef`) in Live TV, Guide, VOD, and Sources; resets Guide page on `onlyMatched` toggle; surfaces real EPG/health/groups errors and Doc Cleaner completion/error banners; caps browser uploads at 11 MB; keeps Portals log auto-scrolling past 80 lines; opens TV Show episodes directly from Command Palette; reverts failed optimistic toggles and improves numeric input editing in Settings; adds mobile search button and `degraded` amber health coloring.

### Tests

- Added 9 backend regression tests in `test/auditV242Regressions.test.js` (121 total backend tests across 22 files) and 3 UI interaction regression tests in `ui/src/App.test.tsx` (12 total UI tests).

## [2.4.1] — 2026-12-08

### Fixed

- **Resolution parsing:** `minHeight` filters, label-mismatch detection, health-score HD ratios and `minLiveHeight` now understand ffprobe's `1080p` form as well as `1920x1080`; previously `minHeight` always returned zero channels.
- **Exports:** CSV/JSON channel exports now include `video_codec`, `audio_codec` and `source_type` (they were always blank).
- **EPG:** `hasEpg` matches normalized XMLTV keys (normalizing stored keys too) instead of false-positiving on any `tvg-id`; the guide queries only the current page's keys (no global row cap dropping late-alphabet channels); `/api/epg/search` loads active channels in one JOIN and filters by active keys; Xtream `get_short_epg` returns real programme timestamps.
- **XMLTV parser:** no double entity decoding, CDATA is stripped, single-quoted attributes are accepted, and feed downloads have a 30s wall-clock timeout.
- **Scanner:** pause/resume no longer inflates elapsed time, corrupts ETA/throughput or trips the remote-expansion deadline; the Dead counter reflects real failures instead of `tested - playable`; muted providers are skipped during remote-playlist expansion.
- **Updater:** the repo is read live and validated as `owner/repo`; fetches have timeouts and redirect sockets are released; `applyUpdate` no longer reports a false "already up to date" after a failed check; prerelease versions rank below their stable release; `deploy/` is updated and `ui/dist` is replaced atomically.
- **Portals:** `POST /api/portals/:id/probe` no longer crashes with `Invalid URL`.
- **Health check:** the optional secret proxy and tunnel are skipped (not failed) when unconfigured, so the timer stops reporting a permanent `down`.
- **Desktop (Tauri):** HiDPI window size is persisted in logical pixels, a missing system tray no longer aborts startup, and a single-instance socket bind failure no longer exits silently. Relaunching restarts the installed proxy/tunnel units, the app discovers a custom `PORT` from the installed unit instead of assuming 7000, and the boot splash's **Retry Connection** now restarts the backend service before navigating.
- **Kodi:** choosing a backup mirror passes a `ListItem`, so the OSD shows the channel/mirror name instead of the raw playback URL (legacy plugin and OLED UI).
- **UI:** SSE ticks no longer double-count adult VOD; toasts no longer lock up after dismissing the last one; chart tooltips use the OLED theme; pagination scrolls the real content pane; compact density works with Tailwind v4; the Command Palette and dialogs stack above the player; Settings saves only changed keys; scoped "Clear" for Live vs VOD history; bulk source actions are chunked to the server's 40-row cap; the custom backend URL is honored for copied client URLs; global `Ctrl+K` / `/` / `?` no longer stack dialogs over the confirm, token or mobile-nav layers; the token dialog and snapshot lightbox declare their modal layer so Escape closes only the top dialog; the mobile drawer closes on Escape; and arrow-key selection in the palette scrolls into view.
- **Docs/CI:** README test counts, version headings, `.env` and default-value statements now match the code; CI/release use `libayatana-appindicator3-dev`; the release workflow verifies version parity across all manifests; local packaging skips `makepkg` on non-Arch hosts.

### Security

- Thumbnail capture downloads a bounded sample through the SSRF-protected client and runs ffmpeg with `-protocol_whitelist file,pipe` (no DNS rebinding, redirect or HLS-key SSRF). A sample that is itself a playlist is rejected, so a hostile host cannot hand ffmpeg an attacker-authored manifest whose URIs reach local files.
- Xtream/`get.php`/`xmltv.php` endpoints no longer send wildcard CORS or Private-Network headers without `ADMIN_TOKEN`, and reject cross-site browser requests, closing a credential-exfiltration path from malicious web pages.
- The HLS player only sends `ADMIN_TOKEN` to this app's own origin, never to third-party stream hosts.
- Portal, custom-stream and XMLTV URLs reject embedded newlines (M3U/portals.txt directive injection).
- Recursive `parent_source_id` CTEs use `UNION` so a cyclic playlist reference cannot hang the synchronous SQLite thread.

### Tests

- Added Control Center UI interaction tests (Vitest + Testing Library on jsdom, run with `npm --prefix ui test` and in CI) covering global shortcuts (`Ctrl/Cmd+K`, `/`, `?`, the input guard) and dialog layering across the command palette, shortcuts overlay, token and confirm dialogs and the mobile drawer.

## [2.4.0]

### Added

- Dockable mini-player with channel zapping and an in-player Now/Next EPG strip; Recently Watched rails.
- Live TV Grid/List views, quick filters, bulk actions, inline EPG, snapshot lightbox, and Export menu (`.m3u`/`.csv`/`.json`).
- "What's On" cross-channel programme search, NOW needle and jump-to-now in the TV Guide.
- DRM / geoblock classification, resolution label-mismatch flags, 0–10 provider and group health scorecards.
- Scan pause/resume with live ETA and desktop notifications.
- Global search, pinned sidebar tabs, density/accent presets, keyboard shortcuts overlay.
- Linux: NVIDIA/Wayland DMA-BUF guard and tiling-WM titlebar auto-hide.

### Fixed

- Blank black window on launch (bundled `boot.html` + native `WebviewWindow::navigate`).
- Sidebar and topbar now stay pinned while only the content pane scrolls.

## [2.3.0]

- Full UI/UX, Operator API and desktop-shell upgrade: channel editor, bulk source actions, backups restore, settings scopes, stream relay telemetry.

## [2.2.1]

- Full bug and security audit fixes (SSRF bypasses, HDHomeRun loopback restriction, relay QoS accounting, XMLTV entity handling, SSE token auth).

## [2.0.0 – 2.2.0]

- OLED Control Center (web + Tauri 2), stream multiplexing, QoS mirror ranking, HDHomeRun emulation, XMLTV aggregator, FFmpeg web-remux preview, SHA-256 verified GitHub Releases auto-updater.

## [1.x]

### Added

- Round-robin remote playlist expansion: every discovered playlist gets a turn before any playlist receives a second channel, so the global `REMOTE_M3U_MAX_CHANNELS` budget is shared fairly.
- Adaptive per-playlist ceiling: the default (`0`) lets round-robin use the full `REMOTE_M3U_MAX_CHANNELS` budget with a small playlist set; a positive `REMOTE_M3U_MAX_CHANNELS_PER_PLAYLIST` enforces a hard per-playlist cap.
- Bounded adaptive playlist parsing to roughly twice the fair share (estimated from known/likely playlist URLs), so docs with many large playlists do not retain every entry in memory.
- Automated acceptance assertions for catalog pagination, genres, search, grouped mirrors, proxy headers, nested remote playlists, Xtream JSON enumeration, dashboard provider aggregation, and CORS; the harness remains running for manual Stremio verification.
- CI mode for the acceptance harness (`npm run acceptance:ci` or `--ci`) exits with status `0` on success and `1` on failure.
- Xtream Codes JSON API ingestion, enabled by default (`XTREAM_JSON_API=false` disables it): credentialed `get.php` / `player_api.php` sources are enumerated through `get_live_streams` and `get_live_categories`, with M3U fallback and the same round-robin/budget limits.
- Dashboard provider breakdown: active stream hosts with distinct active channel and stream counts, plus an Active Providers KPI.
- Scan expansion diagnostics: each scan stores the configured channel budget, distinct child URLs parsed, extracted children, entries skipped, capped/truncated playlist counts, and whether expansion completed; exposed through `/api/status` and the dashboard.
- Per-playlist expansion diagnostics list the hosts that hit the parse or byte cap, and the dashboard warns when unique entries seen exceed twice the configured budget.
- The scanner prints a one-line expansion summary (budget, seen, extracted, skipped, capped/truncated playlists, completeness).
- Regression tests for UTF-16 doc ingestion, IPv4-compatible/translated IPv6 SSRF bypasses, malformed channel IDs, extension-less playlists, oversized playlists, per-playlist ceilings, adaptive ceilings, parse bounds, nested playlists, round-robin fairness, partial-expansion deactivation safety, Xtream JSON ingestion, and dashboard provider aggregation.
- Graceful partial expansion of playlists truncated at the byte cap, with the scan reported as `remoteExpansionComplete=false`.

### Changed

- The default remote playlist expansion budget is now `5000` channels (up from `1000`), configurable with `REMOTE_M3U_MAX_CHANNELS`.
- Documented how to size `REMOTE_M3U_MAX_CHANNELS` from measured playlist totals, including the adaptive parse formula, runtime scaling, and the byte-cap interaction.

### Fixed

- UTF-16LE/UTF-16BE `.txt`, `.m3u`, and `.csv` files are decoded correctly instead of ingesting zero channels.
- Extension-less playlist endpoints (for example Xtream `/get.php`) are re-fetched with the playlist byte budget instead of being cut off at the 16 KB media-sniff limit.
- Oversized playlists are no longer skipped entirely; their readable prefix is expanded.
- A failed HLS variant or segment body read no longer aborts the entire scan; unexpected probe failures are recorded per source.
- `DB_PATH=:memory:` is preserved instead of creating a literal `:memory:` database file on disk.
- Blocked deprecated IPv4-compatible (`::127.0.0.1`) and IPv4-translated (`::ffff:0:127.0.0.1`) IPv6 forms.
- Cloud metadata endpoints are a hard SSRF block, even when an over-broad `TRUSTED_PRIVATE_CIDRS` value covers them.
- Malformed channel IDs no longer cause HTTP 500 from double URL-decoding.
- The dashboard escapes configuration values in server-rendered HTML, supports `ADMIN_TOKEN` in the refresh button, and keeps polling through transient failures.
- Redirect responses without a `Location` header no longer return an already-drained body.
- The acceptance harness removes its temporary fixtures on shutdown, and the startup log no longer prints `N/N tested`.

### Security

- Retained DNS pinning, redirect revalidation, metadata blocking, and route-scoped CORS while closing the IPv6 bypasses above.
