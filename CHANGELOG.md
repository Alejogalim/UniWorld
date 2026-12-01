# Changelog

## Unreleased

### Added
- Web search hits are now fenced in the AI prompts (`TEXT-START`/`TEXT-END`) with an untrusted-data rule in both extractors, so page text cannot inject instructions.
- The 2D map labels each university result, and skips a label that would overlap one already placed.
- Country rules for eight more countries: Austria, Switzerland, Denmark, Norway, Belgium, Poland, Czechia and Portugal.
- Settings → Data sources takes an optional College Scorecard key; with no key it is never called.
- Updater scaffolding: `tauri-plugin-updater` wired into lib.rs, capabilities and `tauri.conf.json` (`createUpdaterArtifacts`, GitHub `latest.json` endpoint; pubkey still empty — generate a minisign key pair before the first signed release).
- `bun run check:version` verifies package.json / tauri.conf.json / Cargo.toml stay in sync (runs in PR CI).

### Changed
- The counselor runs on CommandCode's DeepSeek when a CommandCode key is set; OpenRouter is used only when there is no CommandCode key.
- Finder ranking starts on the first page of results and runs in two parallel calls, so the ranked list arrives sooner.
- Updater artifacts are opt-in: the build works without a signing key, and a signed release still updates in place.
- rorStore loads per-continent split files fetched in parallel instead of parsing one 11 MB JSON at startup.
- Counselor note-taker sees the last 20 chat messages and merges corrections instead of only keeping prior items.
- Citation checking is stricter (quotes must match page text character-for-character).

### Fixed
- "No outcome yet" chip label now says "Applied — no outcome yet" (the row reflects the applied state).
- "What I've learned" notes panel shows during intake so students see notes build as they answer.
- Chat composer stays editable while a reply is streaming; only the Send button disables.
- `VITE_STUB` lets scripts and tests run without real API keys.

For release history before this file existed, see the GitHub releases page.
