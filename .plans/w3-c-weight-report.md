# W3.C — UI weight

Status: done, 2026-11-30. Branch `w3-c-ui-weight` (worktree `w3-c-ui-weight`).
Harness: `scripts/perf/measure.ts` against the **production build** (`VITE_STUB=1 bun run build` + `vite preview` on :4173).
Raw numbers: `.plans/perf/w3c-before-gpu.json`, `w3c-after-gpu.json`, `w3c-before-prod-gpu.json`, `w3c-after-prod-gpu.json`, `w3c-dev-gpu.json`.

## Targets

| Target (master plan W3.C) | Before | After | |
|---|---|---|---|
| Startup JS (entry + eagerly imported chunks) ≤ 750 kB | **1,235.2 kB** (1 file) | **693.4 kB** (6 files) | met, 56.6 kB headroom |
| Startup JS, gzip | 372.8 kB | 223.2 kB | −40 % |
| Finder first frame (click → first globe pixel) ≤ 400 ms | 518.5 ms median | 434.6 ms median cold, **395.5 ms** median warm | **not met reliably**, see below |
| First contentful paint | 344 ms median | 272 ms median | |
| App ready (shell's Find link exists) | 311.5 ms median | 242 ms median | |

The first-frame target is not met on every run: the workstation carried a load average of 5–6 from parallel worktrees, and the same build produced 395–622 ms cold clicks across 22 runs. What is now certain and load-independent is that **the click no longer waits for a bundle**: the 2.03 MB globe chunk is requested at first paint and has arrived before the click (before: requested *by* the click, arrived 80–136 ms later). The residual 390–400 ms is WebGL scene construction inside `Globe.tsx`, which this task's file list does not include — see "What is left".

## Startup JS

`dist/index.html` pulls 6 files (entry + its static imports + `modulepreload`s):

| File | Before | After |
|---|---|---|
| `index-*.js` (entry) | 1,235.2 kB | 282.3 kB |
| `profile-*.js` (profile + schemas, zod) | — | 182.8 kB |
| `proxy-*.js` | — | 137.8 kB |
| `dist-*.js` | — | 89.4 kB |
| `rolldown-runtime-*.js` | — | 0.7 kB |
| `use-reduced-motion-*.js` | — | 0.4 kB |
| **total** | **1,235.2 kB** | **693.4 kB** |

(The before build had one chunk; the two shared chunks `profile`/`proxy` are the same modules the entry used to inline — they simply became shared between the entry and the screen chunks.)

CSS: 69.6 → 68.4 kB. All JS in `dist`: 2,963.9 kB (was 3,075 kB): the flags are asset files now instead of React components, and the screens are separate chunks.

What left the entry, measured one change at a time:

- **Flags**: 236.3 kB (build with the flag import stubbed: 1,235.2 → 998.9 kB).
- **Screens**: six route chunks, 17.8–25.9 kB each (`Onboarding` 23.2, `Counselor` 19.9, `Finder` 25.9, `MyUnis` 21.0, `Settings` 17.8, `UniDetail` 9.2) plus the shared chunks they pulled out of the entry.
- **Locales**: 39.3 kB → 12 chunks of ≤ 5.3 kB.
- **`build.target: "esnext"`**: the Tauri WebView is a known engine, so Vite's legacy down-levelling is gone (part of the 282 kB entry).

## Flags

`src/ui/components/Flag.tsx` used `import * as Flags from "country-flag-icons/react/3x2"`: one React SVG component per flag, 236 kB of the entry chunk, to draw 20 px discs.

Now the same 267 SVGs ship as individual asset files and the component renders `<img src={url}>` inside the existing ring/round wrapper:

- `vite.config.ts` adds an `@flags` alias to `node_modules/country-flag-icons/3x2` and `Flag.tsx` builds a name→URL map from `import.meta.glob("@flags/*.svg", { eager: true, query: "?url", import: "default" })`. The map is the only thing in the entry (part of the 282 kB).
- `build.assetsInlineLimit` returns `false` for `country-flag-icons` SVGs, so they are not inlined as data URLs (they are all under the 4 kB default limit, so without this the map would have carried ~650 kB of base64).
- `loading="lazy"` + `decoding="async"`: only the flags on screen are fetched. Opening the country list (250 `<img>` flags) painted 42 of them when screenshotted, the rest being below the fold; each flag is ≤ 5.3 kB (British Indian Ocean Territory), and all 259 emitted files together are 175.3 kB (`gb-wls`, `vi`, `ai` and `cy` are the 2 kB band).
- Unknown codes still fall back to the plain chart-grey disc; no raw code text (The Caps Rule).

Visual difference, checked with screenshots at 2× device scale (`.plans/perf/w3c-flags-before.png` / `w3c-flags-after.png`): the inline SVG letterboxed the flag inside the 20 px circle (a band with transparent margins), the `<img>` with `object-cover` fills the circle. That is the "circular country disc" DESIGN asks for; nothing else about the discs changed (same 20 px box, ring, radii, alignment).

Dev-mode caveat: Vite rewrites each `?url` glob entry into its own module import, so in `bun run dev` `Flag.tsx` costs 267 module requests (cached, localhost). The production build has no such cost.

## Lazy screens and the Finder prefetch

`src/app/router.tsx` keeps every route and every path exactly as it was; only the element trees changed:

- Six `React.lazy` screens. Each route element is wrapped in a `Screen` boundary whose fallback is a centred app `Spinner` in a `h-full w-full` grid cell — the same box the screen fills, so the working column never collapses or jumps (DESIGN's loading idiom).
- `prefetchFinder()` warms the Finder: its screen chunk, the 3D map chunk and the 2D map chunk. `main.tsx` calls it from `requestAnimationFrame` + `setTimeout` after `render()`, i.e. after the first frame is committed. That is 206.8 kB of Finder chunks + 2,026.3 kB of three.js + 16.0 kB of the 2D map — 2.25 MB, all fetched *after* first paint.

Why prefetch at all: without it the click pays a chunk round trip before three.js even starts (the Finder chunk, then the globe chunk, serially). With it, the globe canvas enters the DOM **9.6–13.6 ms after the click** (measured with `--split`), so the remaining time is the globe's own construction.

## i18n

`src/i18n/index.ts` now ships English only (the boot language and the fallback, so nothing a first paint needs is async) and loads Spanish/Vietnamese through an i18next backend of dynamic imports — one chunk per namespace, 12 chunks, 39.3 kB total, largest 5.3 kB. `changeLanguage` only settles once the bundles are in memory, so no key ever renders untranslated when switching; `react.useSuspense` is off so a namespace in flight can never suspend a screen.

Verified at runtime in the built app: clicking Español requested exactly the six `es` chunks (`common, onboarding, counselor, finder, myUnis, settings`) and the shell rendered "Perfil / Brújula / Atlas / Preselección / Configuración" with `<html lang="es">`.

## Runtime numbers

Headless Chromium 155, 1440×900 @1x, ANGLE/OpenGL on the RTX 5070, production build, same harness for both sides. The harness builds with `VITE_STUB=1` (its Tauri IPC mock), which is ~3 kB smaller than the shipped build: 690.2 kB against 693.4 kB. Chunk sizes above are from the shipped build; the runtime numbers are from the stub build, as in W1.A/W2.A. "Cold" = click the Find link the instant it exists; "warm" = reload, let the page settle, then click. Each sample is one fresh page.

| Metric | Before (n) | After (n) | |
|---|---|---|---|
| Finder first frame, cold | 518.5 ms median, 464–555 (8) | 434.6 ms median, 395–622 (22) | −84 ms median |
| Finder first frame, warm | 396.4 ms median, 342–543 (7) | 395.5 ms median, 333–567 (21) | unchanged |
| FCP | 344 ms median, 288–432 (4) | 272 ms median, 212–344 (14) | −72 ms |
| App ready | 311.5 ms median, 264–394 (4) | 242 ms median, 210–283 (14) | −70 ms |
| Globe chunk requested / arrived vs click | requested at the click, arrived 82–136 ms later | requested at 117–156 ms (first paint), arrived 2–95 ms **before** the click | |

The 434.6 ms cold median includes samples taken while other worktrees were compiling. Measured minutes apart under the same load, the pairs read 510.2 / 552.8 ms before vs 407.8 / 402.5 ms after.

Idle and drag behaviour is W1.A's metric and unchanged where it could be measured: 0 globe frames in 5 s idle, main thread 2.3–3.2 %, drag cost p95 3.1–5.2 ms.

### What is left in the 400 ms

Measured on the production build with `--split` and Resource Timing:

- click → Finder commit → globe canvas in the DOM: **9.6–13.6 ms** (the chunk is already there).
- `countries.geojson` (172 kB, 267 country features): requested at the click, **arrived in 3 ms**.
- click → first WebGL clear: **395–400 ms** in a quiet run, 450–620 ms under load.

So the remaining cost is `Globe.tsx`: creating the three.js renderer, building and uploading the 267 country polygon caps (curvature 4) and the first draw. None of those files are in this task's list. The obvious next win — constructing the globe once in the background after first paint (a hidden 1×1 canvas, or `renderer.compile()` + geometry warm-up) — belongs to `src/ui/globe/Globe.tsx`, and would turn the first click into a reveal instead of a construction.

## StrictMode

Kept in `main.tsx`, unchanged. It is inert in a production build (React only double-invokes renders and effects in development), so every number in this report comes from the production build and contains no double mount. Two consequences are documented rather than papered over:

- In dev the Finder's globe effect runs mount → cleanup → mount, so the WebGL scene is built twice; dev-mode first frame measures 774.9 ms cold / 468.9 ms warm (`.plans/perf/w3c-dev-gpu.json`), and dev also serves 73 unbundled JS requests / 19.7 MB. Dev numbers are not comparable with these.
- The Finder prefetch lives in `main.tsx`, outside React, so StrictMode's development double-mount cannot run it twice.

## Dead assets

`src/assets/imgA/` (1.9 MB) is imported by nothing in `src/`, `scripts/` or `index.html` — `rg "imgA"` finds only `README.md`, which embeds four of the screenshots in the project readme. It never reaches the bundle (Vite only emits imported assets), so it contributes 0 bytes to startup; deleting it would break the README, which is outside this task's file list. Left in place deliberately.

## Visual check

`.plans/perf/w3c-before-prod-gpu-light-*` (before) vs `w3c-after-prod-gpu-light-*` and `-dark-*` (after): idle Finder, dock open, 2D idle, 2D country selected, 2D dock. Layout, spacing, glow, starfield and the dock geometry are identical. The one intended difference is the flag discs described above.

## Harness changes

`scripts/perf/` (measurement only, no app code):

- `--url=` runs the harness against `vite preview` (production bundle) as well as the dev server; every number above is from the production build.
- `--startup` measures only app-ready → click → first pixel, cold and warm, ~5 s per theme instead of ~40 s. `--split` adds the canvas poll (off by default: each poll is a main-thread task in the window being timed).
- `startup` block in every result: app ready, FCP, DOMContentLoaded, load, JS request count and encoded/decoded bytes from Resource Timing.
- `finderFirstFrameMs` (cold) and `finderFirstFrameWarmMs` (warm), `globeChunk` and `geoChunk` arrival times, `finderCanvasMs`.
- Results are written after every pass, so a stall in one pass cannot throw away the passes already measured, and `cdp.ts` times out a lost DevTools request after 30 s instead of hanging the whole run.

## Checks

`bun test` 851 pass / 0 fail (68 files, 1.5 s) · `bun run typecheck` clean · `bun run build` clean · `bun run check:i18n` clean (6 namespaces, es, vi match en) · no Rust touched.

## Files

`src/ui/components/Flag.tsx`, `src/app/router.tsx`, `src/main.tsx`, `src/i18n/index.ts`, `vite.config.ts`, `scripts/perf/{measure,cdp}.ts`, this report, `.plans/perf/w3c-*`.

## Checker verification (2026-11-30, post-merge)

Re-checked on top of `improving-plan` at `6dffa0b` (W3.A + W3.B landed; W3.A removed `finder/uni/:rorId`). Merge resolution: `src/app/router.tsx` keeps the lazy `Screen` boundary for every route, adopts `finder/programme` (lazy `ProgrammeScreen`), and drops the deleted `UniDetailScreen`/`finder/uni` route.

**Flags.** Added `src/ui/components/flagAssets.test.ts`: every ISO code in `COUNTRY_CODES` (249), `BP_COUNTRIES` (247), the university rows (all six continent files + the merged list) and `countries.geojson`/`country-continent.json` has a file in `country-flag-icons/3x2`. Built `dist/`: 259 SVG assets, all 259 URLs referenced by JS exist, 0 unreferenced SVGs, 0 missing asset references, no flag inlined as a data URL (the two `data:image/svg+xml` in the entry are the 512×512 app icon). Asset URLs are absolute `/assets/...`; `tauri.conf.json` serves `frontendDist: ../dist` at the custom-protocol root and CSP `img-src 'self'` covers them, so they resolve in the packaged app (no `assetProtocol` needed for bundled files).

**Lazy screens.** `AppShell` wraps the outlet in `ErrorBoundary` on both branches (Finder and the rest), so a rejected chunk import renders the designed reload panel; the `Screen` fallback fills the same `h-full w-full` working-column box the screens fill (no collapse/jump). `finder/programme` is lazy like the other screens.

**i18n.** Added `src/i18n/lazy.test.ts`: en→es→vi switches render each language (not raw keys), all six namespaces are loaded for the settled language, and a key missing from es falls back to English. Startup gap found and fixed (approved by Main): `FirstLaunchGate` now holds the neutral spinner until `i18n.changeLanguage(profile.uiLang)` settles, so a Spanish startup no longer commits an English frame first; a failed language chunk keeps the English fallback and still opens.

**Prefetch.** `prefetchFinder` has exactly one call site (`main.tsx`, inside one `requestAnimationFrame` + `setTimeout`), outside React; no component effect and no second execution path. The lazy imports are module-cached, so the Finder's own import does not refetch.

**Sizes (shipped build, this merge).** `dist/index.html` startup graph: 9 files, **681.5 kB raw / 219.8 kB gzip** (report said 693.4/223.2 from its pre-W3.A base) — target ≤750 kB met with 68.5 kB headroom. Entry `index` 284.4 kB, `profile` 183.7 kB, `proxy` 137.8 kB, `dist` 89.4 kB, plus four small chunks. 259 flag SVGs total 171.2 kB (report 175.3 kB). All JS in `dist` is 6,195.6 kB, not 2,963.9 kB: W3.A added the bundled careers dataset (`data/careers/occupations.json`, 2.6 MB) and the source adapters, which the core barrel puts in the shared screen chunk. That shared chunk (`Input-*.js`, **3.36 MB**) is statically imported by every screen, so the first screen still downloads it; it is not in the startup graph above. Fixing it means breaking up the `@/core` barrel (screen imports of `MissingKeyError`/`DEFAULT_MODEL` pull all sources + careers) — outside this task's files, worth a follow-up.

**Checks.** `bun test` 829 pass / 0 fail (67 files, 1.2 s) · `bun run typecheck` clean · `bun run build` clean · `bun run check:i18n` clean (6 namespaces, es, vi match en).
