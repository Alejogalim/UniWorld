# W2.A — 2D Equal Earth map, 3D/2D toggle, performance hint

Status: done, 2026-11-30. Branch `w2-a-2d-map`. Harness extended in `scripts/perf/` (CDP, no dependencies);
raw numbers in `.plans/perf/w2a-final-gpu-gpu.json` and `.plans/perf/w2a-final-ss-swiftshader.json`.

## What was built

| # | Change | Files |
|---|---|---|
| 1 | **2D map**: Equal Earth projection (Šavrič, Patterson & Jenny, 2018) drawn with Canvas2D. Cached `Path2D` per country; one cached fill per coverage class plus one coastline; graticule; hover/select/continent highlight; result-university markers; pan, wheel/pinch zoom with eased camera; fly-to country/continent; HiDPI (DPR capped at 2×); light and dark themes. | `src/ui/map2d/Map2D.tsx`, `projection.ts`, `palette.ts` |
| 2 | **Premium rendering**: the world is drawn as the projection's own silhouette with an ember rim — the flat-map counterpart of the globe's atmosphere — so the map floats on the starfield instead of covering it. Selected countries are ember with a soft glow; the hovered country gets an ink edge; land keeps the Land Rule (neutral grey, unsupported land dimmed). | `Map2D.tsx`, `palette.ts` |
| 3 | **Shared interface**: `MapViewProps` (selection, continent highlight, `onToggleCountry`, `flyTo`, `focusCountry`, `listHover`, `markers`, `fill`, `centerOn`, `theme`, `uiLang`). The globe and the 2D map implement the same contract; the Finder passes identical props and has no per-mode branch beyond choosing the component. | `src/ui/globe/mapView.ts`, `Globe.tsx` (type import only) |
| 4 | **Toggle**: `SegmentedControl` (3D / 2D) at the top-right of the working column, above the dock. Starts in 3D on first run, restores the saved choice, persists changes (`settings.map_mode`, cached in `localStorage` for a correct first paint). Switching keeps `scope` selection and re-applies `flyTo`/`focusCountry` on mount. Both maps are separate lazy chunks (`Map2D` 15.8 KB / 5.96 KB gzip; the globe stays lazy at 2.0 MB). | `MapModeToggle.tsx`, `mode.ts`, `Finder.tsx`, `store/settings.ts` |
| 5 | **Performance hint**: during the first globe interactions the Finder samples ~60-frame windows of real rAF intervals. After two windows with p95 > 24 ms it shows a one-time `finder-glass` suggestion above the dock ("Switch to 2D for smoother performance") with a Switch button and a dismiss control. It never switches by itself. Dismissal/accepted state persists in `settings.perf_hint_seen`; reduced motion renders the notice statically. | `finder/perfHint.ts`, `finder/useGlobePerfHint.ts`, `Finder.tsx` |
| 6 | **Harness**: Canvas2D repaint and per-rAF counters; 2D section per theme (click the segment, first frame, 5 s idle, wheel zoom + drag pan at 1× and 4× CPU, screenshots idle/selected/dock); resets the cached mode at page load so each themed run starts in 3D. | `scripts/perf/inject.js`, `scripts/perf/measure.ts` |
| 7 | **i18n**: `map.*` and `perf.*` keys in en, es, vi. | `src/i18n/locales/*/finder.json` |

## Why two canvas layers and CSS transforms

The first implementation redrew the whole vector world every frame. It looked right but measured
2.3 fps under SwiftShader (427 ms between frames): rasterising ~250 even-odd paths over 1440×900 in
software dominated everything, even though the JS draw call itself was cheap.

The shipped renderer paints in two layers:

- **Base** — ocean silhouette + ember rim, graticule, land, coastline — the expensive vector render.
- **Overlay** — selection glow, hover edge, result markers — cheap, redraws on interaction.

While the camera moves, both layers are composited with the exact affine transform between the
camera they were drawn at and the live camera (`translate` + `scale`, origin 0 0). That costs a
compositor transform rather than a repaint. When the camera settles (120 ms after the last input, or
when easing ends) both layers are redrawn sharp at the new camera. Nothing runs at rest.

The affine mapping is exact because the projection is static: `screenB = s·screenA + t` with
`s = zoomB / zoomA`, so a pan or zoom has no geometric error — only temporary bitmap resampling.

## Measurements

Harness: `VITE_STUB=1 bun run dev`, headless Chromium 155 at 1440×900 @1×, CDP, `Page.startScreencast`
keeps frames flowing. Two backends: ANGLE/OpenGL on the RTX 5070 and SwiftShader (software, the weak-GPU
proxy). Definitions:

- **2D frame cost** = rAF callback start → end for the map's animation frame (layer transform update).
- **Redraw cost** = Canvas2D repaint of both layers on settle or interaction (the vector work).
- **Cadence** = interval between rAF frames; this is the smoothness the student sees.
- **Idle frames** = Canvas2D repaints while nothing changes (must be 0).

### GPU pass (ANGLE/OpenGL, RTX 5070)

| Metric | Light | Dark |
|---|---|---|
| 3D idle 5 s, globe frames / main thread | 0 / 2.42% | 0 / 2.40% |
| 3D drag cost p95 (unchanged) | 2.9 ms | 3.9 ms |
| 3D drag 4× cost p95 (unchanged) | 17.3 ms (median 11.5) | 11.6 ms |
| 3D Finder first frame | 644 ms | 486 ms |
| **2D first frame** | **489 ms** | **394 ms** |
| **2D idle 5 s, canvas frames** | **0** | **0** |
| 2D idle main thread | 4.59% | 2.40% |
| **2D pan/zoom frame cost p50 / p95, 1×** | **0.0 / 0.2 ms** | **0.1 / 0.1 ms** |
| **2D pan/zoom frame cost p50 / p95, 4×** | **0.1 / 0.7 ms** | **0.1 / 0.7 ms** |
| 2D cadence interval p50 / p95 | 16.7 / 16.7 ms | 16.7 / 16.7 ms |
| 2D settle redraw cost p95, 1× / 4× | 0.4 / 1.6 ms | 0.3 / 2.1 ms |

### Software pass (SwiftShader)

| Metric | Light | Dark |
|---|---|---|
| 3D idle 5 s, globe frames / main thread | 0 / 3.08% | 0 / 3.13% |
| 3D drag 4× cost p95 (unchanged) | 56.8 ms | 50.3 ms |
| **2D first frame** | **617 ms** | **465 ms** |
| **2D idle 5 s, canvas frames** | **0** | **0** |
| 2D idle main thread | 4.67% | 2.89% |
| **2D pan/zoom frame cost p95, 1×** | **0.5 ms** | **0.4 ms** |
| **2D pan/zoom frame cost p95, 4×** | **0.9 ms** | **0.9 ms** |
| 2D cadence interval p50 / p95, 1× | 33.3 / 50.0 ms | 33.3 / 33.4 ms |
| 2D cadence interval p50 / p95, 4× | 33.2 / 33.4 ms | 33.3 / 33.4 ms |
| 2D settle redraw cost p95, 1× / 4× | 1.4 / 2.8 ms | 1.1 / 0.6 ms |

Before the two-layer change the same harness measured the 2D map at **427 ms per frame (≈2.3 fps)**
under SwiftShader, with a 0.3 ms JS cost — the frames were waiting on software rasterisation of the
vector world, not on JavaScript. The cached-layer renderer moves that work to one settle frame and
runs the interaction at 30 fps (one 50 ms outlier in the light 1× window), with the same JS cost.

Reduced motion: globe still 0 frames, 0 presented frames, 1.16% (GPU) / 0.97% (SwiftShader) main thread.
The 2D map also snaps camera requests instead of easing and skips the arrival ease.

## Acceptance

| Requirement | Result |
|---|---|
| 2D pan/zoom p95 ≤ 4 ms at 1× | **0.2 ms light / 0.1 ms dark** (GPU), **0.5 / 0.4 ms** (SwiftShader). Pass. |
| 2D pan/zoom p95 ≤ 16.7 ms at 4× | **0.7 ms both** (GPU), **0.9 ms both** (SwiftShader). Pass. |
| Smooth under SwiftShader | 30 fps steady (`p50` 33.3 ms), one 50 ms frame in the light 1× window; previously 2.3 fps. Pass, with the cadence note below. |
| Idle 0 frames | **0 Canvas2D repaints in 5 s** in both themes on both backends; only the ten star twinkles present frames. Pass. |
| Screenshots look polished, both themes, both modes | `w2a-final-gpu-gpu-{light,dark}-{idle,dock}.png` (3D) and `…-2d-{idle,selected,dock}.png` (2D); same set for SwiftShader. The 2D shots show the ember rim, the land palette, the starfield around the world, and a selected country's glow. |
| Toggle persists | `map_mode` written to settings and to `localStorage`; restored once per session. Covered by `src/ui/map2d/mode.test.ts` (default 3D, saved 2D restored, new choice persisted). The harness runs against the IPC stub, so the real SQLite row is not exercised there. |
| `bun test` | **638 pass / 0 fail** (50 files). |
| `bun run typecheck` | clean. |
| `bun run build` | clean; `Map2D` 15.82 KB (5.96 KB gzip), `Globe` still a separate 2.0 MB lazy chunk. |
| `bun run check:i18n` | clean (en/es/vi). |

## DESIGN.md changes needed (planner-owned; not edited)

1. **§ The Globe → “The Globe and the 2D map”.** Add: 2D is an Equal Earth projection (Šavrič et al.,
   2018) fitted to the working column. Ocean is the projection's own silhouette (same `--globe-ocean`),
   with an ember rim — dark `mix(ocean, ember, 0.85)`, light `mix(ocean, ember, 0.35)`, the same mixes as
   the sphere's atmosphere — so the map floats on the stars. Land `#d9d9d9` / `#26262a`, unsupported land
   mixed 55% toward the ocean. Faint graticule. Selected countries are `--signal` with a soft ember glow;
   the hovered country gets an ink edge; result universities are small ember dots with a halo. No idle
   frames; HiDPI capped at 2×.
2. **§ Atlas.** Add the 3D / 2D segmented control at the top-right of the working column, above the dock
   (pill track on shoal, chosen segment raised on the panel fill — the existing `SegmentedControl`). The app
   starts in 3D; the choice is remembered per device.
3. **§ Motion.** 2D camera easing has a 90 ms time constant (settles in under half a second); requests snap
   under reduced motion. While the camera moves the layers are composited with an exact CSS transform of the
   last sharp render; the sharp redraw happens when the camera settles (120 ms). Both are student-caused.
4. **§ Gradients & Glow, item 7.** The atmosphere rule now covers the 2D world rim as well as the 3D sphere.
   Add the 2D selection glow (ember-1, blurred, under the selected countries) as part of the same exception.
5. **New short section, “Performance suggestion”.** After two measured windows of ~60 frames with p95
   frame interval above 24 ms, the Finder shows a one-time glass notice above the dock: “Animation is heavy
   on this device. Switch to 2D for smoother performance.”, one secondary action (Switch to 2D) and a quiet
   dismiss. It never switches automatically; it never returns once dismissed or accepted; it is static under
   reduced motion. Stored in `settings.perf_hint_seen`.

## Open problems

- **Cadence under SwiftShader** is 30 fps (`p50` 33.3 ms) with a 50 ms p95 outlier in one window, while the
  per-frame cost is under 1 ms. The limit is software compositing of two full-window canvases, not the map's
  JS or canvas work. Dropping the overlay layer when nothing is selected/marked would shave one layer;
  not done because selection feedback needs it.
- **Motion sharpness.** During a large fly-to the layers are a transformed bitmap until the camera settles,
  so coastlines soften briefly. At the map's 14× maximum the scale between settle points is large; an
  intermediate redraw (e.g. every 250 ms) would sharpen long flights at the cost of one raster frame each.
- **Markers are 2D-only.** `markers` is part of the shared contract but `Globe.tsx` ignores it: the globe file
  was in scope only for the shared interface. Adding a labels layer there is a small follow-up.
- **Hover/selection on the WebGL globe** remain unexercised by the headless harness (same as W1.A). The 2D
  map's selection is exercised by a real click in the harness.
- **Two promoted canvases** cost about 2 × 1440 × 900 × 2² × 4 B ≈ 41 MB at 2× DPR. A single canvas with an
  offscreen world cache would halve the layers if memory becomes a concern.
- The 2D first frame (394–617 ms) includes the lazy chunk and the bundled Natural Earth GeoJSON; it is
  independent of the globe's first frame. Prefetching the chunk when the Finder opens would hide it.

## Checks

`bun test` 638 pass / 0 fail · `bun run typecheck` clean · `bun run build` clean ·
`bun run check:i18n` clean. No Rust changed, so no `cargo check`.
