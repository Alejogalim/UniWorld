# W6 — Interaction performance (typing, navigation, idle)

Branch `w6-perf`. Symptom reported: typing feels slow (each letter takes a long time to appear) and moving
between the rail screens (Counselor / Finder / My universities / Settings) feels heavy.
Everything below is measured, not estimated.

## Root causes

| # | Cause | Where |
|---|---|---|
| 1 | The route outlet was animated with `AnimatePresence mode="wait"`: the old screen faded out for 180 ms **before** the new one mounted, then the new one faded in for another 180 ms, repainting the whole window every frame. Measured: **236–302 ms** from click to the next screen being painted. | `src/ui/layout/AppShell.tsx:174-186` (old) |
| 2 | On the Finder, the ten always-animating star twinkles sit in a full-window layer **above the globe's full-window WebGL canvas**. Every twinkle frame recomposites the window: measured **41 ms/frame → 16 ms** with the twinkle layer held (`.plans/perf/attribution-finder-idle.json`, same-run A/B). | `src/ui/layout/Starfield.tsx` |
| 3 | My universities and Settings were `<React.lazy>` chunks nobody warmed, so the first visit paid for its own chunk inside the navigation (Settings: 147 ms with the chunk vs 40–48 ms once warm). | `src/app/router.tsx`, `src/main.tsx` |
| 4 | The country filter re-folded all ~250 labels (`normalize('NFD')` + regex) on every keystroke, and laid out and painted all 250 rows inside the dock over the globe. | `src/ui/screens/finder/CountryPicker.tsx` |
| 5 | The chat composer measured the textarea twice per keystroke (`onChange` resize plus a `useLayoutEffect` on `draft`), i.e. two forced layouts of the whole log. | `src/ui/screens/counselor/ChatPane.tsx:44-47` (old) |

## What changed

| File | Change |
|---|---|
| `src/ui/layout/AppShell.tsx` | Screens swap in place: no `AnimatePresence`, no exit/enter fade. The screen-title plot animation stays as the motion cue on the screens that have a title. `Starfield` is told the Finder is on screen. |
| `src/ui/layout/Starfield.tsx` | `startSky` returns a controller with `stop()` / `pause(paused)`; the new `still` prop holds the twinkles and the shooting star while the Finder owns the motion. Nothing else about the sky changes (canvas, twinkle shapes, colours, pauses on blur/hidden all as before). |
| `src/app/router.tsx`, `src/main.tsx` | `prefetchScreens()` warms My universities and Settings 1.2 s after the Finder prefetch. |
| `src/ui/screens/finder/CountryPicker.tsx` | The folded label index is built once per UI language; a keystroke only filters. Rows carry `.country-row`. |
| `src/index.css` | `.country-row { content-visibility: auto; contain-intrinsic-size: auto 36px }` — rows away from the viewport skip layout and paint (WebKitGTK ignores it, Chromium/WebView2 use it; the rows are exactly 36 px, so scroll geometry is unchanged). |
| `src/ui/screens/counselor/ChatPane.tsx` | One textarea measurement per keystroke (`onChange` only). |

## Harness

- `scripts/perf/webkit-probe.js` + `scripts/perf/interaction-inject.js` (new): loads the app in **WebKitGTK 2.54.1**
  (the engine Tauri uses on Linux) through a GTK WebView with `WEBKIT_DISABLE_DMABUF_RENDERER=1`, the same
  software path as the user's `bun run tauri dev`. It mocks the Tauri IPC (one saved profile, a 48-message
  counselor conversation), then measures, with `requestAnimationFrame` and a `setTimeout(0)` inside the frame
  callback (so software paint on the main thread is included):
  - **keystroke → paint**: the `input` event timestamp → the frame that lays the glyph out → the moment the
    main thread is free after that frame (reported as `settle`);
  - **navigation**: click → the first painted frame after the old screen left the document;
  - **idle**: frame-interval distribution on each screen;
  - screenshots.
- `scripts/perf/interaction.ts` (new): the headless-Chromium pass used for the acceptance numbers — 20
  keystrokes per field, React commit count per keystroke through a DevTools hook installed before the bundle,
  a CPU profile of the typing run, navigation and idle main-thread share, at 1× and at `Emulation.setCPUThrottlingRate 4`.

Both are measurement-only; no app code is changed for them.

## Results — WebKitGTK, software rendering, production build

Window 1200×800 requested; the GTK window came up ~1624×1015 CSS px at DPR 1.18 on this box, which is the
large-window case. Medians of two runs each (`before-webkit-1200-*.json`, `after-webkit-1200-*.json`).

| Metric | before | after |
|---|---|---|
| Navigation click → next screen painted, cold: Counselor→Finder / Finder→My universities / My universities→Settings / Settings→Counselor | 26 / 70–74 / 236–240 / 298–302 ms | 28–29 / 67–71 / 40–48 / 28–31 ms |
| Navigation, second pass (everything warm) | 21 / 85–94 / 233–236 / 279–295 ms | 21–22 / 91–92 / 28–29 / 24–29 ms |
| Keystroke → paint, counselor chat, p50 / p95 | 18 / 19 ms | 18 / 19 ms |
| Keystroke → paint, Finder country filter, p50 / p95 | 32–33 / 34–35 ms | 31–33 / 34–35 ms |
| Finder idle frame interval, p50 | 25–58 ms (40 → 17 fps) | 16–17 ms (60 fps) |
| Counselor / My universities / Settings idle frame interval, p50 | 16–19 ms | 16–19 ms |

Dev build, same engine (`before-webkit-dev.json` / `after-webkit-dev.json`): counselor typing 19/20 → 18/20 ms,
country filter 34/38 → 32/38 ms, navigation 122/63/230/310 → 138/84/186/106 ms. Development is not slower than
production for typing; on navigation it still pays for unbundled modules, so the production row is the one to read.

## Results — headless Chromium, CPU 4× (`before-gpu-4x.json` / `after-gpu-4x.json`)

| Metric | before | after |
|---|---|---|
| Keystroke → next frame, p95: counselor / country filter / careers input | 13.9 / 14.3 / 16.3 ms | 15.4 / 14.2 / 15.1 ms |
| Navigation, click → painted: Finder / My universities / Settings / Counselor | 24.2 / 43.7 / 374.1 / 372.9 ms | 64.6 / 26.0 / 66.8 / 42.9 ms |
| Idle main thread: Counselor / Finder / My universities / Settings | 1.2 / 1.0 / 1.5 / 4.1 % | 1.3 / 0.6 / 1.7 / 2.8 % |
| React commits per keystroke | 1 | 1 |

At 1× (`before-gpu-1x.json` / `after-gpu-1x.json`): navigation 16 / 16.5 / **393.3 / 407.7** ms →
12.2 / 18.4 / 16.2 / 10.3 ms; typing p95 ≤ 16.2 → ≤ 14.5 ms; idle ≤ 1.9 % → ≤ 0.8 %.
The Chromium CPU profile of 20 keystrokes is ~2–4 ms of script (`jsxDEV`, `prepareFreshStack`, the textarea
`resize`); the rest of a keystroke is the browser's paint, and the commits are one per key with the work in the
composer's own subtree.

## Acceptance

| Target | Result |
|---|---|
| Keystroke → paint p95 ≤ 16 ms at 1× | Counselor 19 ms, Finder 34 ms in WebKitGTK (the real engine, software). Chromium 1×/4×: ≤ 15.4 ms. **Miss** at 1× in WebKitGTK, where one full-window composite is already 16–19 ms; this was 18–19 ms before the change too. See "What is left". |
| Keystroke → paint p95 ≤ 50 ms at 4× | ≤ 15.4 ms (Chromium 4×). Pass. |
| Navigation p95 ≤ 100 ms at 1× | After: 28 / 67–71 / 40–48 / 28–31 ms cold, 21–29 / 91–92 / 28–29 / 24–29 ms warm; worst 92 ms. Before: up to 302 ms. Pass. |
| Idle main thread ≤ 5 % | Chromium 0.6–2.8 % at 4×; WebKitGTK idle is 60 fps on every screen including the Finder (was 17–40 fps there). Pass. |
| React commits per keystroke = the input's own subtree | 1 commit per keystroke on every field; the profile shows only the composer's own `resize` and React's `prepareFreshStack`. |

## What is left (measured, not done)

- **The fixed background stack is the keystroke's cost.** With `.star-field`, `.ambient-haze` and `.star-twinkles`
  hidden, one counselor keystroke drops from **19 ms to 4 ms** (`attribution-typing-layers.json`, same run). The
  background is three full-window layers (star canvas, ember haze gradient, twinkle layer) that every repaint
  blends over. Merging the haze gradient into the star canvas (a look-identical change: it is painted over the same
  stars on the same ground) is the next step; it touches the surface tokens that `DESIGN.md` describes, so it needs
  the planner's call.
- **The Finder dock costs ~12 ms more per keystroke than the Counselor composer** because it sits over the live
  WebGL canvas. Hiding the canvas measures 19 → 13 ms. That is the price of the globe as a full-bleed background;
  not changed.
- `DESIGN.md` now needs one line: the sky holds on the Finder (planner-owned file, not edited).

## Screenshots

- Counselor, before: `.plans/perf/before-webkit-counselor.png` — after: `.plans/perf/after-webkit-counselor.png`
- Finder, before: `.plans/perf/before-webkit-finder.png` — after: `.plans/perf/after-webkit-finder.png`
- Chromium, 1×/4×: `.plans/perf/{before,after}-gpu-{1x,4x}-{counselor,finder}.png`

The look is unchanged at rest: same rail, glass dock, globe, stars, composer. The only visible difference is that
the star twinkles and the shooting star are held while the Finder is on screen (the globe is that screen's motion),
and that screens appear immediately instead of fading.

## Checks

`bun test` 853 pass / 0 fail · `bun run typecheck` clean · `bun run build` clean · `bun run check:i18n` clean.
No Rust changes, so no `cargo check`.

## Caveats

- The probe's window size varies between runs (Hyprland/the GTK WM clamped 1200×800 to 796–1624 CSS px wide), which
  moves every paint-bound number by up to ~2×. Every before/after pair above was measured in the same session,
  alternating; the reported deltas are larger than that spread, and the Finder idle row is a same-run A/B.
- WebKitGTK has no equivalent of CDP's `Performance.getMetrics`, so "idle main thread" in the real engine is the
  frame interval (60 fps = no work), not a percentage; the percentage rows come from Chromium.

# Round 2 — one sky layer, and what dev mode costs

## Root causes of what was left

1. **The sky was three stacked full-window layers**: a *transparent* star canvas, a full-window ember-haze gradient above it, and the twinkle layer. Every repaint (a keystroke, a caret blink, a scroll) blends all of them again in the software compositor, and a transparent full-window layer cannot be copied: it must be blended over the window background every frame. Measured: hiding the three layers took one counselor keystroke from 19 ms to 4 ms.
2. **The Finder dock paid for the globe's WebGL surface**: an overlay over the full-window map re-composites that surface on every keystroke. Measured: hiding the canvas 26 → 17 ms; halving its area 26 → 21 ms. That cost is the product's full-bleed globe; not changed.

## What changed

- `src/ui/layout/Starfield.tsx`, `src/index.css`: the star canvas is now **one opaque element**. Its CSS background is the ground (`--background`) plus the *same* `radial-gradient(60% 45% at 50% 100%, ember-1, transparent 70%)` the haze layer used, with the strength folded into the colour through a new `--haze-alpha` token (dark 0.14, light 0.3). The canvas pixels are only the stars. `.ambient-haze` is gone.
- `src/ui/layout/AppShell.tsx`: the haze `<div>` is gone (two sky layers remain: the canvas and the twinkle wrapper).
- `DESIGN.md`: the haze entry, the Starfield method and layer bullets now describe the single opaque canvas, and the Starfield "Pauses" bullet records that the Atlas holds the sky.
- `scripts/perf/webkit-probe.js`: `--quick` (typing + navigation, no idle windows), `--fullscreen` (fixed geometry for the look screenshots), a reliable dock-opening phase, a window-size guard and a one-time reload if the app never paints.

## Look proof

The star positions are random per load by design, so the pair is compared on the glow profile at fixed points (mean of a 40x6 crop, 0-255); the layout, the dock and the content are identical because the harness serves the same mocked profile and conversation:

| point (device px) | before | after |
|---|---|---|
| bottom centre (960, 1190) | 35 | 35 |
| (860, 1190) | 31 | 31 |
| (760, 1190) | 27 | 26 |
| (1160, 1190) | 27 | 26 |
| (960, 1000) | 17 | 17 |
| (960, 900) | 7 | 7 |
| top (960, 60) | 0 | 0 |

Within one level everywhere; the gradient is literally the same declaration. The screenshots are
`.plans/perf/sky-full-before-{counselor,finder}.png` and `.plans/perf/sky-full-after-{counselor,finder}.png`
(1920x1200). The Finder pair differs only where the sphere's arrival turn was at a different phase when the
frame was captured; its sky points (rail corner, bottom-left) match.

## Results — WebKitGTK 2.54, software, prod build, 941 x 1176 device px window

Medians of 3-4 runs; every run's `env.width` was 796 CSS px (the probe pins it).

| metric | before | after |
|---|---|---|
| counselor chat, keystroke → paint, p50 / p95 | 18 / 19 ms | 10.5 / 11 ms |
| Finder country dock, keystroke → paint, p50 / p95 | 31 / 35 ms | 17 / 21 ms |
| navigation (Counselor→Finder / →My unis / →Settings / →Counselor), median | 212 / 60 / 116 / 220 ms | 84 / 59 / 34 / 25 ms |
| dev build: counselor chat, p50 / p95 | 19 / 23.5 ms | 11 / 12 ms |
| dev build: Finder dock, p50 / p95 | 31 / 33.5 ms | 18 / 21 ms |
| dev build: navigation, median | 452 / 62 / 137 / 226 ms | 110 / 54 / 106 / 126 ms |

Dev mode adds **~1-2 ms** to a keystroke (11→12 chat, 21→21 dock) and nothing structural: StrictMode's
double render and framer-motion's dev checks are not what the student feels. Dev *navigation* is 1.3-4x
slower than production because Vite serves every module separately (Settings 106 vs 34 ms); that is the
dev server, not the app.

Targets: counselor chat p95 ≤ 16 ms -> **11-12 ms**. Finder dock p95 ≤ 20 ms -> **20-22 ms** (median 21;
it is the globe's surface, measured 17 ms without the map).
