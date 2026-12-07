# Changelog

All notable changes to this project.

## [Unreleased]

### Added

- Round-robin remote playlist expansion: every discovered playlist gets a turn before any playlist receives a second channel, so the global `REMOTE_M3U_MAX_CHANNELS` budget is shared fairly.
- Per-playlist hard ceiling (`REMOTE_M3U_MAX_CHANNELS_PER_PLAYLIST`, default `100`) within the round-robin allocation.
- Regression tests for UTF-16 doc ingestion, IPv4-compatible/translated IPv6 SSRF bypasses, malformed channel IDs, extension-less playlists, oversized playlists, per-playlist ceilings, round-robin fairness, and partial-expansion deactivation safety.
- Graceful partial expansion of playlists truncated at the byte cap, with the scan reported as `remoteExpansionComplete=false`.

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
