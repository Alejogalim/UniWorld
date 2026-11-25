# Changelog

## Unreleased

### Added
- Web search hits are now fenced in the AI prompts (`TEXT-START`/`TEXT-END`) with an untrusted-data rule in both extractors, so page text cannot inject instructions.
- Updater scaffolding: `tauri-plugin-updater` wired into lib.rs, capabilities and `tauri.conf.json` (`createUpdaterArtifacts`, GitHub `latest.json` endpoint; pubkey still empty — generate a minisign key pair before the first signed release).
- `bun run check:version` verifies package.json / tauri.conf.json / Cargo.toml stay in sync (runs in PR CI).

### Changed
- rorStore loads per-continent split files fetched in parallel instead of parsing one 11 MB JSON at startup.
- Counselor note-taker sees the last 20 chat messages and merges corrections instead of only keeping prior items.
- Citation checking is stricter (quotes must match page text character-for-character).

### Fixed
- "No outcome yet" chip label now says "Applied — no outcome yet" (the row reflects the applied state).
- "What I've learned" notes panel shows during intake so students see notes build as they answer.
- Chat composer stays editable while a reply is streaming; only the Send button disables.
- `VITE_STUB` lets scripts and tests run without real API keys.

For release history before this file existed, see the GitHub releases page.
