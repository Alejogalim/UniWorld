<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="src/assets/logo/uniworld-mark-dark.svg">
    <img src="src/assets/logo/uniworld-mark-light.svg" width="80" alt="UniWorld orbit mark">
  </picture>
</p>

<h1 align="center">UniWorld</h1>

<p align="center">Find real universities worldwide, with a source for every fact.</p>

UniWorld is a desktop app for high-school students in IB, AP or US programs. **Compass** helps the student think through careers, **Atlas** finds universities that teach them, and **Shortlist** tracks every application. Every fact carries a source link and a verified quote, or it says "Not found — check official site". The interface ships in English, Español and Tiếng Việt, in a dark or light theme.

## Screenshots

<img src="src/assets/imgA/compass-start.png" width="900" alt="Compass career guidance">

<img src="src/assets/imgA/atlas-search.png" width="900" alt="Atlas university finder">

<img src="src/assets/imgA/shortlist-grid.png" width="900" alt="Shortlist of tracked universities">

<img src="src/assets/imgA/settings-dark.png" width="900" alt="Settings screen">

## Development

Prerequisites: [Bun](https://bun.sh), Rust stable, and the Tauri 2 system dependencies (see https://v2.tauri.app/start/prerequisites/).

VITE_STUB=1 bun run dev runs the UI against stub data (no keys, no network).

```bash
bun install
bun tauri dev
bun run build
bun test
bun run typecheck
bun run check:i18n
bun run build:globe -- <path to ne_110m_admin_0_countries.geojson>
bun run build:ror
```

`bun run check:i18n` verifies that every language file has exactly the same keys as English, with no empty strings. Pull requests run the same checks on CI (`.github/workflows/pr.yml`: tests, typecheck, i18n check, vite build, `cargo check`).

Releases: see [CHANGELOG.md](CHANGELOG.md); run `bun run check:version` to confirm package.json, tauri.conf.json and Cargo.toml versions match before tagging.

Project layout: `src/ui` (screens and primitives), `src/app` (shell, routing, wiring), `src/core` (AI, counselor, finder, grounding), `src/store`, `src/i18n`, `src/db`, `src-tauri`, `data/`, `scripts/`.

## Current supported languages

English, Español, Tiếng Việt.

## Data attribution

ROR (CC0), Hipo university-domains-list (MIT), Natural Earth (public domain), `countries-list` (MIT), `country-flag-icons` (MIT), Google Sans (bundled for offline use).

## License

MIT. See [LICENSE](LICENSE).
