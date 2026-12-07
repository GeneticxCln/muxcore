# `doc/` Source Folder

Place your link files here. Supported formats:

- **`.m3u` / `.m3u8`**: Standard Extended M3U playlists (`#EXTINF`, `tvg-id`, `tvg-logo`, `group-title`, `#EXTVLCOPT`).
- **`.txt` / `.md`**: One link per line (`https://...`), `Channel Name | https://...`, or `Group | Channel Name | https://...`.
- **`.csv`**: Header-aware CSV with `url` (required) and optional `name`, `group`, `logo`, `tvg_id`, `user_agent`, `referer`.
- **`.docx`**: Word documents containing visible URLs or embedded hyperlinks.

Changes to this folder are picked up automatically when the addon is running.
