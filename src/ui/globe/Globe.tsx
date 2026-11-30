import { useEffect, useRef, useState, type RefObject } from 'react';
import Globe, { type GlobeInstance } from 'globe.gl';
import { useReducedMotion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import type { Continent, UiLang } from '@/core/contracts';
import { SUPPORTED_COUNTRIES } from '@/core/config';
import { countryName } from '@/ui/data/countries';
import { continentOf, loadCountries, viewForCountry, type CountryFeature, type GeoView } from './geo';

export interface GlobeViewProps {
  /** ISO codes of the selected countries. */
  selected: Set<string>;
  highlightContinent: Continent | null;
  onToggleCountry: (iso: string) => void;
  /** Changes identity to request a camera move. */
  flyTo: GeoView | null;
  /** Country to focus from the list; null clears the label. */
  focusCountry: string | null;
  /** Raw list hover, applied immediately so the globe stops turning before the camera tween starts. */
  listHover: boolean;
  /** Fill the parent (full-bleed background) instead of drawing a square. */
  fill?: boolean;
  /** Keep the sphere centred on this element instead of the canvas (the Finder globe runs under the rail). */
  centerOn?: RefObject<HTMLElement | null>;
  theme: 'light' | 'dark';
}

/** Curvature of the country caps in degrees: 4 is smooth at this camera distance with a third of the triangles of 2. */
const POLYGON_CURVATURE = 4;
/** Pixel-ratio cap: the sphere is flat fill, so above 1.5 the extra samples cost fill rate and buy nothing. */
const PIXEL_RATIO_CAP = 1.5;
/** Frames keep flowing this long after the last input, so hover, presses and tweens finish. */
const IDLE_MS = 500;
/** One slow arrival turn (DESIGN: the globe rotates at 0.35 deg/s), then the scene rests. */
const SPIN_MS = 1800;
/** three-globe's build-in: the scene scales 0 → 1 over 600 ms after the globe layer is ready. */
const BUILD_IN_MS = 700;

interface Palette {
  ocean: string;
  land: string;
  landSide: string;
  /** Graticule lines: the hairline on paper, faint on black. */
  graticule: string;
  hairline: string;
  ink: string;
  signal: string;
  atmosphere: string;
  /** Atmosphere shell thickness, set with the colour so the two change together with the theme. */
  atmosphereAltitude: number;
}

/** The globe tokens are 6-digit hex in src/index.css (shade and mix depend on it), so the value passes through. */
function cssToHex(color: string): string {
  return color.trim();
}

function shade(hex: string, factor: number): string {
  const n = parseInt(hex.slice(1), 16);
  const channel = (shift: number) => Math.round(((n >> shift) & 0xff) * factor);
  return '#' + [16, 8, 0].map((s) => channel(s).toString(16).padStart(2, '0')).join('');
}

/** Linear blend of two #rrggbb colours; t = 0 keeps a, t = 1 gives b. */
function mix(a: string, b: string, t: number): string {
  const na = parseInt(a.slice(1), 16);
  const nb = parseInt(b.slice(1), 16);
  const channel = (shift: number) => {
    const ca = (na >> shift) & 0xff;
    const cb = (nb >> shift) & 0xff;
    return Math.round(ca + (cb - ca) * t);
  };
  return '#' + [16, 8, 0].map((s) => channel(s).toString(16).padStart(2, '0')).join('');
}

/** Reads the app tokens so the globe always matches the active theme. */
function readPalette(theme: 'light' | 'dark'): Palette {
  const styles = getComputedStyle(document.documentElement);
  const token = (name: string) => cssToHex(styles.getPropertyValue(name).trim());
  const land = token('--land');
  const ocean = token('--globe-ocean');
  const ember = token('--ember-1');
  const hairline = token('--hairline');
  return {
    ocean,
    land,
    landSide: shade(land, 0.82),
    graticule: theme === 'dark' ? mix(ocean, hairline, 0.6) : hairline,
    hairline,
    ink: token('--foreground'),
    signal: token('--signal'),
    // Dark: a faint ember tint on black. Light: a soft peach ember rim on paper (plan 26).
    atmosphere: theme === 'dark' ? mix(ocean, ember, 0.85) : mix(ocean, ember, 0.35),
    atmosphereAltitude: theme === 'dark' ? 0.2 : 0.12,
  };
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/**
 * The one expressive object in the Finder (DESIGN.md "The Globe"). Built once per mount;
 * accessors are re-applied from refs so hover, selection and theme never recreate the scene.
 *
 * The scene renders on demand: a short arrival turn, then the animation loop is paused and only
 * wakes for input, camera tweens and hover changes. Idle costs no frames, which is what keeps the
 * Finder usable on software-rendered WebKitGTK.
 */
export default function GlobeView({
  selected,
  highlightContinent,
  onToggleCountry,
  flyTo,
  focusCountry,
  listHover,
  fill = false,
  centerOn,
  theme,
}: GlobeViewProps) {
  const { t, i18n } = useTranslation('finder');
  const reduceMotion = useReducedMotion() ?? false;
  const containerRef = useRef<HTMLDivElement>(null);
  const globeRef = useRef<GlobeInstance | null>(null);
  const [countries, setCountries] = useState<CountryFeature[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Mutable view state read by the accessors (so re-applying never needs new closures).
  const state = useRef({
    selected,
    highlightContinent,
    focusCountry,
    globeHover: null as string | null,
    pointerInside: false,
    pointerOverGlobe: false,
    fill,
    centerOn: (centerOn ?? null) as RefObject<HTMLElement | null> | null,
    /** The globeOffset in px currently applied (the pointer hit test uses it). */
    offset: [0, 0] as [number, number],
    palette: null as Palette | null,
    uiLang: i18n.language as UiLang,
    /** Hover note listing the verified-coverage countries (i18n). */
    coverageLabel: '',
    onToggleCountry,
    reduceMotion,
    /** Key of the styles last sent to the globe; the setters run only when it changes. */
    appliedKey: '',
    /** Pending requestAnimationFrame for a style update, 0 when none. */
    frame: 0,
    /** Set once the scene exists: re-applies styles now, and schedules them for the next frame. */
    applyNow: (() => {}) as () => void,
    schedule: (() => {}) as () => void,
    /** Runs the render loop for `ms` (default: a short window) and pauses again when it goes quiet. */
    wake: (_ms?: number) => {},
    /** Ends the arrival turn; every pointer press or sphere hover calls it. */
    stopSpin: () => {},
    /** Starts the arrival turn once the geometry is on screen. */
    startSpin: () => {},
  });
  state.current.selected = selected;
  state.current.highlightContinent = highlightContinent;
  state.current.focusCountry = focusCountry;
  state.current.fill = fill;
  state.current.centerOn = centerOn ?? null;
  state.current.onToggleCountry = onToggleCountry;
  state.current.reduceMotion = reduceMotion;
  state.current.uiLang = (i18n.resolvedLanguage ?? 'en') as UiLang;
  state.current.coverageLabel = t('globe.coverage', {
    countries: SUPPORTED_COUNTRIES.map((iso) => countryName(iso, state.current.uiLang)).join(', '),
  });

  // Build the scene once.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const s = state.current;

    const isOn = (iso: string) =>
      s.selected.has(iso) || (s.highlightContinent !== null && continentOf(iso) === s.highlightContinent);
    // Verified coverage is deepest in SUPPORTED_COUNTRIES; their land keeps full opacity, the rest dims.
    const supported: Set<string> = new Set(SUPPORTED_COUNTRIES);
    // Accessors are created once here and read everything from `s`, so they are never re-created on render.
    const isoOf = (d: object) => (d as CountryFeature).properties.iso;
    // The pointer on the globe wins while it is inside; otherwise the list's focus is the highlight.
    const highlighted = () => (s.pointerInside && s.globeHover ? s.globeHover : s.focusCountry);
    const altitude = (d: object) => (isoOf(d) === highlighted() ? 0.03 : 0.01);
    // Dim = land blended 65% toward the ocean, both themes; land stays neutral grey (Land Rule).
    const capColor = (d: object) => {
      const iso = isoOf(d);
      if (isOn(iso)) return s.palette?.signal ?? 'transparent';
      const p = s.palette;
      if (!p) return 'transparent';
      return supported.has(iso) ? p.land : mix(p.land, p.ocean, 0.65);
    };
    // Sides are only worth drawing where the cap is raised: flat land shows a 1% wall that is under a pixel.
    // An empty colour drops the side material, which halves the draw calls per country.
    const sideColor = (d: object) => {
      const iso = isoOf(d);
      const p = s.palette;
      if (!p || !(isOn(iso) || iso === highlighted())) return '';
      if (isOn(iso)) return shade(p.signal, 0.82);
      return supported.has(iso) ? p.landSide : mix(p.landSide, p.ocean, 0.65);
    };
    const strokeColor = (d: object) => {
      const iso = isoOf(d);
      if (iso === highlighted()) return s.palette?.ink ?? 'transparent';
      return (isOn(iso) ? s.palette?.signal : s.palette?.hairline) ?? 'transparent';
    };

    // Re-sends the accessors only when the hovered id, the selection or the continent highlight changed.
    const applyNow = () => {
      s.frame = 0;
      const globe = globeRef.current;
      if (!globe || !s.palette) return;
      const key = [
        s.globeHover ?? '',
        s.focusCountry ?? '',
        [...s.selected].sort().join(','),
        s.highlightContinent ?? '',
      ].join('|');
      if (key === s.appliedKey) return;
      s.appliedKey = key;
      // One setter is enough: the polygons layer re-reads every accessor on any change. Four setters would
      // digest all countries four times, which is the most expensive thing a hover can do.
      globe.polygonSideColor((d: object) => sideColor(d));
      // The raised country eases over polygonsTransitionDuration; keep frames coming for that.
      s.wake(400);
    };
    // Hover and selection changes land on the next frame, so a burst of pointer moves costs one update.
    const schedule = () => {
      if (s.frame) return;
      s.frame = requestAnimationFrame(applyNow);
    };
    s.applyNow = applyNow;
    s.schedule = schedule;

    // Antialiasing is off: MSAA cost ~3x the frame on software WebKitGTK for little gain on flat fills.
    // The pixel-ratio cap and the atmosphere rim keep the silhouette clean instead.
    const globe = new Globe(el, {
      rendererConfig: { antialias: false, alpha: true, powerPreference: 'high-performance' },
    })
      .backgroundColor('rgba(0,0,0,0)')
      .showGraticules(true)
      .atmosphereAltitude(0.12)
      .polygonsTransitionDuration(state.current.reduceMotion ? 0 : 180)
      .polygonCapCurvatureResolution(POLYGON_CURVATURE)
      .polygonAltitude(altitude)
      .polygonCapColor(capColor)
      .polygonSideColor(sideColor)
      .polygonStrokeColor(strokeColor)
      .polygonLabel((d: object) => {
        const iso = (d as CountryFeature).properties.iso;
        const style =
          'background:var(--panel);color:var(--foreground);border:1px solid var(--hairline);border-radius:20px;padding:6px 12px;font:500 12px/1.3 "Google Sans", system-ui, sans-serif;box-shadow:var(--shadow-float);white-space:nowrap';
        const name = escapeHtml(countryName(iso, state.current.uiLang));
        // aria-label/title equivalent for the WebGL layer: hover names the country, and where
        // verification is deepest, so the coverage hint is discoverable on the map itself.
        const hint = escapeHtml(state.current.coverageLabel ?? '');
        const line = SUPPORTED_COUNTRIES.includes(iso as never) ? name : `${name}<br><span style="opacity:.7">${hint}</span>`;
        return `<div style="${style}">${line}</div>`;
      })
      // A marker for countries with no polygon in the 110m geometry (small islands and territories).
      .labelsData([])
      .labelText((d: object) => (d as { text: string }).text)
      .labelColor(() => state.current.palette?.signal ?? '#ff6a2b')
      .labelSize(0.55)
      .labelDotRadius(0.22)
      .labelAltitude(0.02)
      .labelResolution(3)
      .onPolygonHover((polygon: object | null) => {
        const iso = polygon ? (polygon as CountryFeature).properties.iso : null;
        state.current.globeHover = iso;
        if (iso) stopSpin();
        schedule();
        el.style.cursor = iso ? 'pointer' : '';
      })
      .onPolygonClick((polygon: object) => {
        state.current.onToggleCountry((polygon as CountryFeature).properties.iso);
      });

    const controls = globe.controls();
    const renderer = globe.renderer();
    // The software-composited WebView gains nothing from a sharper globe; cap the fill cost.
    const applyPixelRatio = () => renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, PIXEL_RATIO_CAP));
    applyPixelRatio();
    // The loop starts paused: the first wake (geometry ready, resize, pointer) paints the scene.
    globe.pauseAnimation();

    // --- On-demand rendering -------------------------------------------------------
    // globe.gl runs its own rAF loop that renders every frame. It is stopped whenever nothing is
    // moving, and `wake` restarts it for as long as the interaction needs.
    //
    // A pause freezes whatever the last frame drew, and two things outlive a wall-clock window on a
    // software renderer: one frame can take longer than the window, and three-globe builds the scene in
    // with a 600 ms scale tween (a pause inside it leaves the sphere small or invisible until the next
    // interaction). So the loop sleeps only once the build-in is behind it and a frame has drawn past the
    // window. `lastFrameAt` is the timestamp of the last frame the compositor ran while awake.
    let idleTimer = 0;
    let spinTimer = 0;
    let frameWatch = 0;
    let lastFrameAt = 0;
    /** First frame after the scene exists, plus the build-in: no pause before a frame has drawn past it. */
    let builtInAt = 0;
    const watchFrame = () => {
      lastFrameAt = performance.now();
      if (!builtInAt) builtInAt = lastFrameAt + BUILD_IN_MS;
      frameWatch = requestAnimationFrame(watchFrame);
    };
    const pause = () => {
      if (frameWatch) cancelAnimationFrame(frameWatch);
      frameWatch = 0;
      globe.pauseAnimation();
    };
    const wake = (ms = IDLE_MS) => {
      if (document.hidden) return;
      globe.resumeAnimation();
      if (!frameWatch) frameWatch = requestAnimationFrame(watchFrame);
      window.clearTimeout(idleTimer);
      const deadline = Math.max(performance.now() + ms, builtInAt);
      let attempts = 0;
      const check = () => {
        // 50 retries bound the wait at ~5 s: a lost context or a stalled renderer must not keep a timer alive.
        if ((performance.now() < deadline || lastFrameAt < deadline) && attempts < 50) {
          attempts += 1;
          idleTimer = window.setTimeout(check, 100);
          return;
        }
        idleTimer = 0;
        pause();
      };
      idleTimer = window.setTimeout(check, Math.max(0, deadline - performance.now()));
    };
    const stopSpin = () => {
      window.clearTimeout(spinTimer);
      spinTimer = 0;
      controls.autoRotate = false;
    };
    const startSpin = () => {
      if (s.reduceMotion || document.hidden) return;
      controls.autoRotate = true;
      controls.autoRotateSpeed = 0.35;
      wake(SPIN_MS + IDLE_MS);
      spinTimer = window.setTimeout(stopSpin, SPIN_MS);
    };
    s.wake = wake;
    s.stopSpin = stopSpin;
    s.startSpin = startSpin;

    // No rendering while the window is hidden; the scene wakes when the student comes back.
    const onVisibility = () => {
      if (document.hidden) {
        window.clearTimeout(idleTimer);
        idleTimer = 0;
        pause();
      } else {
        wake(IDLE_MS);
      }
    };
    if (document.hidden) globe.pauseAnimation();
    document.addEventListener('visibilitychange', onVisibility);

    // Presses, drags and wheel zoom drive the camera inside the loop, so they wake it.
    const onPointerDown = () => {
      stopSpin();
      wake(1200);
    };
    const onPointerUp = () => wake(600);
    const onWheel = () => wake(800);
    // Hover detection (tooltip, country highlight) runs inside the loop; moving the pointer wakes it.
    const onPointerMove = (event: PointerEvent) => {
      wake();
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      const camera = globe.camera() as unknown as {
        fov: number;
        position: { length: () => number };
      };
      const distance = Math.max(camera.position.length(), 100);
      const angularRadius = Math.asin(Math.min(1, 100 / distance));
      const tanHalfFov = Math.tan((camera.fov * Math.PI) / 360);
      const projectedRadius = (Math.tan(angularRadius) / tanHalfFov) * (rect.height / 2);
      const dx = event.clientX - rect.left - rect.width / 2 - state.current.offset[0];
      const dy = event.clientY - rect.top - rect.height / 2 - state.current.offset[1];
      const over = dx * dx + dy * dy <= projectedRadius * projectedRadius;
      if (over === state.current.pointerOverGlobe) return;
      state.current.pointerOverGlobe = over;
      state.current.pointerInside = true;
      if (over) stopSpin();
    };
    const onPointerLeave = () => {
      state.current.pointerInside = false;
      state.current.pointerOverGlobe = false;
      state.current.globeHover = null;
      schedule();
    };
    el.addEventListener('pointerdown', onPointerDown);
    el.addEventListener('pointerup', onPointerUp);
    el.addEventListener('wheel', onWheel, { passive: true });
    el.addEventListener('pointermove', onPointerMove);
    el.addEventListener('pointerleave', onPointerLeave);

    let lastAltitude: number | null = null;
    const resize = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      globe.width(Math.floor(width)).height(Math.floor(height));
      applyPixelRatio();
      // Fill mode frames the background globe; otherwise keep the sphere a little further away in a narrow column.
      const altitude = state.current.fill ? 1.85 : width < 480 ? 2.4 : 2.1;
      if (altitude !== lastAltitude) {
        lastAltitude = altitude;
        if (!state.current.focusCountry) {
          globe.pointOfView({ altitude }, 0);
        }
      }
      wake(400);
    });
    resize.observe(el);

    // With an anchor, the canvas may be wider than the column (the Finder runs it under the rail); offset the
    // sphere so its centre stays on the anchor's centre. Re-measured on canvas and anchor resizes (rail toggle).
    const syncOffset = () => {
      const anchor = state.current.centerOn?.current ?? null;
      let next: [number, number] = [0, 0];
      if (anchor) {
        const a = anchor.getBoundingClientRect();
        const r = el.getBoundingClientRect();
        next = [
          Math.round(a.left + a.width / 2 - (r.left + r.width / 2)),
          Math.round(a.top + a.height / 2 - (r.top + r.height / 2)),
        ];
      }
      const [x, y] = state.current.offset;
      if (next[0] === x && next[1] === y) return;
      state.current.offset = next;
      globe.globeOffset(next);
      wake(300);
    };
    const offsetResize = new ResizeObserver(syncOffset);
    offsetResize.observe(el);
    const anchorEl = state.current.centerOn?.current ?? null;
    if (anchorEl) offsetResize.observe(anchorEl);

    globeRef.current = globe;
    return () => {
      resize.disconnect();
      offsetResize.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      window.clearTimeout(idleTimer);
      window.clearTimeout(spinTimer);
      if (frameWatch) cancelAnimationFrame(frameWatch);
      frameWatch = 0;
      cancelAnimationFrame(s.frame);
      s.frame = 0;
      s.appliedKey = '';
      el.removeEventListener('pointerdown', onPointerDown);
      el.removeEventListener('pointerup', onPointerUp);
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('pointermove', onPointerMove);
      el.removeEventListener('pointerleave', onPointerLeave);
      controls.autoRotate = false;
      // Browsers cap live WebGL contexts; the globe remounts often, so release the context explicitly.
      renderer.forceContextLoss();
      const destroy = (globe as unknown as { _destructor?: () => void })._destructor;
      destroy?.call(globe);
      el.replaceChildren();
      globeRef.current = null;
    };
  }, []);

  // Load the country geometry (lazy chunk only).
  useEffect(() => {
    let cancelled = false;
    loadCountries()
      .then((features) => {
        if (!cancelled) setCountries(features);
      })
      .catch((err: unknown) => {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Materials and polygons, and re-skin on theme change.
  useEffect(() => {
    const globe = globeRef.current;
    if (!globe || !countries) return;
    state.current.palette = readPalette(theme);
    const p = state.current.palette;
    // A matte surface: no specular highlight on the sphere.
    const material = globe.globeMaterial() as unknown as {
      color: { set: (hex: string) => void };
      specular: { setScalar: (value: number) => void };
      shininess: number;
    };
    material.color.set(p.ocean);
    material.specular.setScalar(0);
    material.shininess = 0;
    globe.atmosphereColor(p.atmosphere);
    globe.atmosphereAltitude(p.atmosphereAltitude);
    // Graticules are plain line segments in the scene; colour them with the hairline token.
    const graticule = globe
      .scene()
      .children.find((child: { type?: string }) => child.type === 'LineSegments') as
      | { material: { color: { set: (hex: string) => void } } }
      | undefined;
    graticule?.material.color.set(p.graticule);
    globe.polygonsData(countries);
    state.current.appliedKey = '';
    state.current.applyNow();
    // The scene is complete: one slow turn while it settles, then it rests until touched.
    state.current.startSpin();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [countries, theme]);

  // Re-apply styles whenever selection or continent highlight changes.
  useEffect(() => {
    state.current.schedule();
  }, [selected, highlightContinent]);

  // Camera moves.
  useEffect(() => {
    const globe = globeRef.current;
    if (!globe || !flyTo) return;
    const duration = state.current.reduceMotion ? 0 : 900;
    globe.pointOfView(flyTo, duration);
    state.current.wake(duration + 300);
  }, [flyTo]);

  // Reduced motion turns off the polygon rise transition.
  useEffect(() => {
    globeRef.current?.polygonsTransitionDuration(reduceMotion ? 0 : 180);
  }, [reduceMotion]);

  // Stop turning the moment the pointer enters the list, before the debounced camera tween.
  useEffect(() => {
    if (!globeRef.current) return;
    if (listHover) state.current.stopSpin();
    state.current.wake(listHover ? 900 : 300);
  }, [listHover]);

  // List hover focus: fly the camera and keep the country raised until the pointer leaves the list.
  useEffect(() => {
    const globe = globeRef.current;
    if (!globe) return;
    const s = state.current;
    if (!focusCountry) {
      globe.labelsData([]);
      s.schedule();
      s.wake(300);
      return;
    }
    if (!countries) return;
    const view = viewForCountry(focusCountry, countries);
    if (!view) return;
    // Countries without geometry get a label so the camera target is still visible.
    const hasShape = countries.some((f) => f.properties.iso === focusCountry.toUpperCase());
    globe.labelsData(
      hasShape
        ? []
        : [{ lat: view.lat, lng: view.lng, text: countryName(focusCountry, s.uiLang) }],
    );
    s.stopSpin();
    const duration = s.reduceMotion ? 0 : 700;
    globe.pointOfView(view, duration);
    s.wake(duration + 300);
    s.schedule();
  }, [focusCountry, countries]);

  return (
    <div
      className={cn('relative', fill ? 'size-full' : 'aspect-square w-full')}
      aria-label={t('globe.decoration')}
      role="img"
    >
      <div ref={containerRef} className="absolute inset-0" />
      {loadError && (
        <p role="alert" className="absolute inset-x-0 bottom-2 text-center text-sm text-chart-grey">
          {loadError}
        </p>
      )}
    </div>
  );
}
