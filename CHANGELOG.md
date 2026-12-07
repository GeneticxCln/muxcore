# Changelog

All notable changes to this project.

## [Unreleased]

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
