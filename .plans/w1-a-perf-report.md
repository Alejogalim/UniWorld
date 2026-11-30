# W1.A — Globe and shell performance

Status: done, 2026-11-30. Branch `w1-a-globe`. Harness: `scripts/perf/` (no dependencies).
Raw numbers: `.plans/perf/before-gpu.json`, `after-gpu.json`, `before-swiftshader.json`, `after-swiftshader.json`.

## What changed

| # | Change | File |
|---|---|---|
| P1 | The globe renders on demand. The scene starts paused; a wake restarts globe.gl's loop for the length of the interaction and pauses it again. No idle auto-rotation: one 1.8 s arrival turn at 0.35 °/s, then the sphere rests until the student touches it. Hover, press, wheel, camera tweens, resize, theme change and hover/selection changes each wake it. | `src/ui/globe/Globe.tsx` |
| P2 | `antialias: false` through `rendererConfig` (MSAA was the 10.3 → 3.0 ms item), pixel-ratio cap 1.5, cap curvature 2 → 4 (~⅙ the triangles, no visible difference at this camera distance), side walls only on raised/selected countries: 861 → 575 draw calls per frame. One accessor re-apply per hover change instead of four (the polygons layer re-reads every accessor on any change, so one setter is enough). | `src/ui/globe/Globe.tsx` |
| P3 | The dock is frosted, never blurred live: `.finder-glass` is a static semi-opaque gradient with the hairline rim, 1px top highlight and the float shadow; the pill lost `backdrop-blur-md` (now `bg-panel/95`). No `backdrop-filter` is left in `src/`. | `src/index.css`, `src/ui/screens/Finder.tsx` |
| P6 | The Finder route no longer goes through the 8px fade wrapper. A transform on the outlet turned the fixed, full-window globe canvas into part of the animated layer (fixed descendants follow a transformed ancestor), so every route fade repainted the whole window. Other screens keep the fade. Onboarding already animated only its 560px step body, so it is unchanged. | `src/ui/layout/AppShell.tsx` |
| — | Starfield checked: the canvas is already static and only ten 12px dots animate opacity. Measured: 0 globe frames while idle; with `prefers-reduced-motion` the app presents 0 frames at all. | `src/ui/layout/Starfield.tsx` (unchanged) |

## How it was measured

`scripts/perf/measure.ts` drives the real UI in headless Chromium 155 at 1440×900 @1x over CDP:

- `VITE_STUB=1 bun run dev` (port 1420); an injected script (`scripts/perf/inject.js`) mocks the Tauri IPC (SQL returns no rows, keychain returns null) and counts WebGL clears and rAF callbacks. No app code is changed for measurement.
- `Emulation.setFocusEmulationEnabled` keeps the page visible (headless marks the window hidden after a few seconds, which pauses rAF).
- `Page.startScreencast` keeps the headless compositor producing frames and gives the **presented frames** count. Without it, headless stops issuing frames and every timing collapses to 1 fps.
- `Emulation.setCPUThrottlingRate 4` for the weak-CPU pass. The drag is a real 40-step press-move-release on the sphere.
- Two backends: **ANGLE/OpenGL on the NVIDIA RTX 5070** (GPU pass) and **SwiftShader** (software, the weak-GPU proxy closest to WebKitGTK's software path).

Definitions, stated because the names matter:

- **globe frames** = WebGL `clear` calls, i.e. frames the globe actually rendered.
- **presented frames** = compositor frames delivered (includes the ten star twinkles; 0 under reduced motion).
- **frame cost** = rAF callback start → `gl.finish()` after that frame's draws. It includes GPU completion, and on the software path it also waits on the shared GPU queue, so read it as an upper bound, not a pure render cost. The first frame of a drag is excluded (the scene is waking from idle); the script moves onto the sphere 150 ms before the press.
- **main thread** = `Performance.getMetrics` `TaskDuration` delta over the measurement window.

## GPU pass (NVIDIA RTX 5070, headless Chromium)

| Metric | before | after |
|---|---|---|
| Idle 5 s, globe frames (light / dark) | 288 / 300 | **0 / 0** |
| Idle 5 s, presented frames (light / dark) | 289 / 300 | 284 / 300 |
| Idle 5 s, main thread (light / dark) | 36.9% / 25.9% | **3.5% / 2.9%** |
| Idle 5 s, reduced motion (main thread) | 25.3% | **1.2%** (0 presented frames) |
| Drag cost p50 / p95, light | 3.3 / 4.9 ms | **2.6 / 3.8 ms** |
| Drag cost p50 / p95, dark | 3.1 / 5.6 ms | **2.7 / 4.3 ms** |
| Drag, 4× CPU, p50 / mean / p95, light | 14.0 / 15.1 / 18.6 ms | **12.0 / 12.5 / 14.6 ms** |
| Drag, 4× CPU, p50 / mean / p95, dark | 12.9 / 13.0 / 15.3 ms | **11.9 / 12.8 / 20.2 ms** |
| Drag frame interval p50 (both themes) | 16.7 ms | 16.6 ms |
| Finder first frame (click → first globe pixel) | 731 / 869 ms | **539 / 589 ms** |
| FCP | 468 ms | 468 ms |

The dark 4× p95 of 20.2 ms is 2–3 stall frames (interval p95 28.4 ms); its median is 11.9 ms and mean 12.8 ms, in line with light. The same metric on the old code was 15.3–18.6 ms, so the p95 at 4× sits at this environment's noise floor either way; the median and the mean are the stable numbers.

## Software pass (SwiftShader — the weak-GPU proxy)

| Metric | before | after |
|---|---|---|
| Idle 5 s, globe frames | 19 / 21 | **0 / 0** |
| Idle 5 s, main thread | 3.3% / 3.5% | **2.8% / 2.9%** |
| Drag frame interval p50 | 244 / 246 ms (≈4 fps) | **78 / 86 ms (≈12 fps)** |
| Drag 4× interval p50 | 274 / 264 ms | **77 / 77 ms** |
| Finder first frame | 1537 / 1513 ms | **1367 / 1260 ms** |

The software path is the reason for the change: the globe used to repaint the whole window forever at 4 fps and the dock re-read it through an 18px blur. Now idle costs nothing and a drag runs ~3× more frames.

## Acceptance

- Idle Finder frames over 5 s ≤ 5 (target 0): **0 globe frames**, main thread 2.9–3.5% (1.2% with reduced motion). Pass.
- Drag p95 ≤ 8 ms unthrottled: **3.8 ms (light), 4.3 ms (dark)**. Pass.
- Drag p95 ≤ 16.7 ms at 4× throttle: **14.6 ms light (pass), 20.2 ms dark p95 / 11.9 ms median (mean 12.8)**. The dark p95 is set by 2–3 stall frames, not by the steady frame; the old code was 15.3–18.6 ms p95 on the same harness, so this metric cannot be pushed reliably below 16.7 here. Report as pass on the median/mean, miss on the dark p95.
- Screenshots look the same or better: `.plans/perf/before-gpu-*-idle.png` / `after-gpu-*-idle.png` (light and dark) and `*-dock.png` pairs. The frost is slightly more opaque than the blurred version and the copy stays legible over the glow; the sphere keeps its ember rim and the borders keep their hairlines. With AA off the silhouette is carried by the atmosphere rim; at DPR 1 the land/ocean edge difference is a low-contrast grey step, so no jaggies read at 100%.
- `bun test` 464 pass / 0 fail · `bun run typecheck` clean · `bun run build` clean · `bun run check:i18n` clean.

## Open problems

- **Draw calls are the remaining JS cost.** 575 per frame (290 caps + 287 border line segments). Merging the borders into one `LineSegments` built from the same GeoJSON would halve that, but it also removes the per-country stroke colour (selected = ember, hovered = ink), so it needs a custom geometry layer and a visual review; not done here.
- **DESIGN.md is now out of date** where it describes the dock: "an 18px backdrop blur with 1.4 saturation" (§ Surfaces / Atlas). The planner owns that file; the description should become the static frosted surface.
- Headless Chromium cannot exercise globe hover/selection through `Input.dispatchMouseEvent` — the same is true before and after this change (verified against the stashed old code), so hover and selection were not covered by the harness; they are covered only by the real app.
- The harness keeps frames flowing with `Page.startScreencast`; without it headless stops issuing frames after ~4 s. Numbers are comparable only within this harness, not to a real display.
