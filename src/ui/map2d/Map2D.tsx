import { useEffect, useRef, useState } from 'react';
import { useReducedMotion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import type { UiLang } from '@/core/contracts';
import { SUPPORTED_COUNTRIES } from '@/core/config';
import { countryName } from '@/ui/data/countries';
import { continentOf, loadCountries, viewForCountry, type CountryFeature } from '@/ui/globe/geo';
import type { MapMarker, MapViewProps } from '@/ui/globe/mapView';
import { watchPixelRatio } from './dpr';
import { placeLabels, type LabelCandidate } from './labels';
import { alpha, readMapPalette, type MapPalette } from './palette';
import {
  countryAt,
  equalEarth,
  graticule,
  projectCountry,
  WORLD_HALF_HEIGHT,
  WORLD_HALF_WIDTH,
  type ProjectedCountry,
  type Ring,
} from './projection';

/** HiDPI cap: twice the CSS size is crisp at any display; above that the fill rate buys nothing. */
const PIXEL_RATIO_CAP = 2;
/** The world leaves a small margin at fit zoom. */
const FIT_PADDING = 0.96;
const MIN_ZOOM = 1;
const MAX_ZOOM = 14;
/** Time constant of the camera easing, in ms. ~400 ms to settle, and it always eases out. */
const EASE_MS = 90;
/** A press that moves less than this (CSS px) is a click on a country, not a pan. */
const CLICK_SLOP = 5;
const WHEEL_ZOOM = 0.0014;
/** After the last camera movement, redraw the sharp vector layer this soon. */
const SETTLE_MS = 120;
/** Marker labels: same face as the UI, tabular enough at 11 px to stay legible on the map. */
const LABEL_FONT = '500 11px "Google Sans", "Inter Variable", system-ui, sans-serif';
const LABEL_LINE_HEIGHT = 13;
const LABEL_PADDING_X = 4;
/** Marker halo radius (7 px) plus air. */
const LABEL_GAP = 10;
const LABEL_MARGIN = 4;

interface Camera {
  x: number;
  y: number;
  zoom: number;
}

interface CountryShape {
  country: ProjectedCountry;
  path: Path2D;
}

interface World {
  countries: ProjectedCountry[];
  shapes: CountryShape[];
  byIso: Map<string, CountryShape>;
  /** Union of the countries with deep verified coverage, and of the rest (dimmed like the globe). */
  supportedPath: Path2D;
  dimPath: Path2D;
  coastPath: Path2D;
  /** The projection's silhouette: the ocean's edge, which is also the 2D atmosphere rim. */
  outlinePath: Path2D;
}

function ringPath(ring: Ring): Path2D {
  const path = new Path2D();
  path.moveTo(ring[0], ring[1]);
  for (let i = 2; i < ring.length; i += 2) path.lineTo(ring[i], ring[i + 1]);
  path.closePath();
  return path;
}

function countryPath(country: ProjectedCountry): Path2D {
  const path = new Path2D();
  for (const ring of country.rings) path.addPath(ringPath(ring));
  return path;
}

/** The world's edge: both antimeridian edges meeting at the poles, closed into one lens. */
function worldOutlinePath(): Path2D {
  const path = new Path2D();
  let started = false;
  const trace = (lng: number, from: number, to: number) => {
    const step = from < to ? 2 : -2;
    for (let lat = from; step > 0 ? lat <= to : lat >= to; lat += step) {
      const [x, y] = equalEarth(lng, lat);
      if (!started) {
        path.moveTo(x, y);
        started = true;
      } else {
        path.lineTo(x, y);
      }
    }
  };
  trace(180, -90, 90);
  trace(-180, 90, -90);
  path.closePath();
  return path;
}

/** Builds the cached paths. This runs once per load, never per frame. */
function buildWorld(features: readonly CountryFeature[]): World {
  const supportedList = new Set<string>(SUPPORTED_COUNTRIES);
  const shapes: CountryShape[] = [];
  const byIso = new Map<string, CountryShape>();
  const supportedPath = new Path2D();
  const dimPath = new Path2D();
  const coastPath = new Path2D();
  for (const feature of features) {
    const projected = projectCountry(feature);
    if (!projected) continue;
    const shape = { country: projected, path: countryPath(projected) };
    shapes.push(shape);
    byIso.set(projected.iso, shape);
    (supportedList.has(projected.iso) ? supportedPath : dimPath).addPath(shape.path);
    coastPath.addPath(shape.path);
  }
  return {
    countries: shapes.map((shape) => shape.country),
    shapes,
    byIso,
    supportedPath,
    dimPath,
    coastPath,
    outlinePath: worldOutlinePath(),
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Fit the world into the working column (never under the rail), not just the canvas. */
function fitScale(width: number, height: number): number {
  if (width <= 0 || height <= 0) return 1;
  return Math.min(width / (WORLD_HALF_WIDTH * 2), height / (WORLD_HALF_HEIGHT * 2)) * FIT_PADDING;
}

/** Camera zoom for a globe altitude: the globe's world view (1.85) maps to 1, closer views zoom in. */
function zoomForAltitude(altitude: number): number {
  return clamp((1.85 / Math.max(0.05, altitude)) ** 1.35, MIN_ZOOM, 10);
}

/**
 * The 2D Atlas: an Equal Earth world drawn with Canvas2D, sharing the globe's props, data and
 * colours.
 *
 * Two layers. The base (ocean, graticule, land, coastline) is a cached vector render; the
 * overlay (selection glow, hover edge, result markers) is cheap and redraws on interaction.
 * While the camera moves, the layers are composited with an exact affine CSS transform of the
 * last sharp render, so a pan or zoom costs compositor work rather than a full repaint. When the
 * camera settles, both layers are redrawn sharp at the new camera. Nothing runs at rest.
 */
export default function Map2DView({
  selected,
  highlightContinent,
  onToggleCountry,
  flyTo,
  focusCountry,
  markers,
  fill = false,
  centerOn,
  theme,
  uiLang,
}: MapViewProps) {
  const { t, i18n } = useTranslation('finder');
  const reduceMotion = useReducedMotion() ?? false;
  const containerRef = useRef<HTMLDivElement>(null);
  const baseRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const [hoverLabel, setHoverLabel] = useState<{ name: string; x: number; y: number } | null>(null);
  /** False until the country geometry is projected; focus requests wait for it instead of being dropped. */
  const [geometryReady, setGeometryReady] = useState(false);
  const reduceRef = useRef(reduceMotion);
  reduceRef.current = reduceMotion;

  // Latest props, read by the long-lived draw/event closures.
  const props = useRef({ selected, highlightContinent, onToggleCountry, markers, theme, uiLang });
  props.current = { selected, highlightContinent, onToggleCountry, markers, theme, uiLang };

  const state = useRef({
    world: null as World | null,
    features: [] as CountryFeature[],
    graticule: graticule(30),
    palette: null as MapPalette | null,
    cam: { x: 0, y: 0, zoom: 1 } as Camera,
    target: { x: 0, y: 0, zoom: 1 } as Camera,
    /** Camera the base layer was last drawn at; null until the first draw. */
    baseCam: null as Camera | null,
    /** Camera the overlay was last drawn at. */
    overlayCam: null as Camera | null,
    box: { w: 0, h: 0 },
    /** Canvas offset in CSS px so the map centre follows the working column (rail collapse). */
    offset: { x: 0, y: 0 },
    dpr: 1,
    fit: 1,
    hoverIso: null as string | null,
    /** Measured label widths, keyed by text: one canvas measurement per label, not per draw. */
    labelWidths: new Map<string, number>(),
    /** Country under each marker, resolved once per marker instead of on every overlay draw. */
    markerIso: new WeakMap<MapMarker, string | null>(),
    dragging: false,
    dragStart: null as null | { x: number; y: number; cam: Camera; moved: number },
    pointers: new Map<number, { x: number; y: number }>(),
    pinch: null as null | { distance: number; zoom: number; anchorX: number; anchorY: number },
    raf: 0,
    baseRaf: 0,
    overlayRaf: 0,
    settleTimer: 0,
    lastFrame: 0,
    intro: false,
    schedule: () => {},
    redrawBase: () => {},
    redrawOverlay: () => {},
  });

  // The renderer and the input handlers are created once; everything they need lives in refs.
  useEffect(() => {
    const el = containerRef.current;
    const base = baseRef.current;
    const overlay = overlayRef.current;
    if (!el || !base || !overlay) return;
    const baseCtx = base.getContext('2d');
    const overlayCtx = overlay.getContext('2d');
    if (!baseCtx || !overlayCtx) return;
    const s = state.current;

    const centre = () => ({
      x: s.box.w / 2 + s.offset.x,
      y: s.box.h / 2 + s.offset.y,
    });

    const toScreen = (cam: Camera, x: number, y: number): [number, number] => {
      const scale = s.fit * cam.zoom;
      const c = centre();
      return [c.x + (x - cam.x) * scale, c.y - (y - cam.y) * scale];
    };

    const toPlane = (px: number, py: number): [number, number] => {
      const scale = s.fit * s.cam.zoom;
      const c = centre();
      return [s.cam.x + (px - c.x) / scale, s.cam.y - (py - c.y) / scale];
    };

    const clampCamera = (cam: Camera): Camera => {
      const scale = s.fit * cam.zoom;
      if (scale <= 0) return cam;
      const halfW = s.box.w / (2 * scale);
      const halfH = s.box.h / (2 * scale);
      const x = halfW >= WORLD_HALF_WIDTH ? 0 : clamp(cam.x, -WORLD_HALF_WIDTH + halfW, WORLD_HALF_WIDTH - halfW);
      const y = halfH >= WORLD_HALF_HEIGHT ? 0 : clamp(cam.y, -WORLD_HALF_HEIGHT + halfH, WORLD_HALF_HEIGHT - halfH);
      return { x, y, zoom: clamp(cam.zoom, MIN_ZOOM, MAX_ZOOM) };
    };

    const isHighlighted = (iso: string) => {
      const highlight = props.current.highlightContinent;
      return props.current.selected.has(iso) || (highlight !== null && continentOf(iso) === highlight);
    };

    /** The static layer at one camera: ocean, graticule, land and a coastline. */
    const drawBase = (cam: Camera) => {
      const p = s.palette;
      const world = s.world;
      const { w, h } = s.box;
      const dpr = s.dpr;
      if (!p || !world || w <= 0 || h <= 0) return;
      const scale = s.fit * cam.zoom;
      const c = centre();
      baseCtx.setTransform(1, 0, 0, 1, 0, 0);
      baseCtx.clearRect(0, 0, base.width, base.height);
      const plane = () =>
        baseCtx.setTransform(
          dpr * scale,
          0,
          0,
          -dpr * scale,
          dpr * (c.x - cam.x * scale),
          dpr * (c.y + cam.y * scale),
        );
      baseCtx.save();
      plane();
      // Ocean: the projection's own silhouette, so the map floats on the stars like the globe does.
      baseCtx.fillStyle = p.ocean;
      baseCtx.fill(world.outlinePath);
      // Ember rim: the flat map's atmosphere. Three cheap strokes instead of a shadow blur, which
      // would rasterise a huge blur buffer on every settle redraw.
      baseCtx.lineJoin = 'round';
      baseCtx.lineCap = 'round';
      baseCtx.strokeStyle = p.atmosphereGlow;
      baseCtx.lineWidth = 6 / scale;
      baseCtx.globalAlpha = 0.18;
      baseCtx.stroke(world.outlinePath);
      baseCtx.lineWidth = 2.5 / scale;
      baseCtx.globalAlpha = 0.34;
      baseCtx.stroke(world.outlinePath);
      baseCtx.strokeStyle = p.atmosphere;
      baseCtx.globalAlpha = 0.85;
      baseCtx.lineWidth = 1 / scale;
      baseCtx.stroke(world.outlinePath);
      baseCtx.globalAlpha = 1;
      // Everything else stays inside the world's edge.
      baseCtx.clip(world.outlinePath);

      // Graticule under the land, in screen space so it stays a hairline at every zoom.
      baseCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      baseCtx.strokeStyle = p.graticule;
      baseCtx.lineWidth = 1 / dpr;
      baseCtx.globalAlpha = 0.45;
      baseCtx.beginPath();
      for (const ring of s.graticule) {
        const [x0, y0] = toScreen(cam, ring[0], ring[1]);
        baseCtx.moveTo(x0, y0);
        for (let i = 2; i < ring.length; i += 2) {
          const [x, y] = toScreen(cam, ring[i], ring[i + 1]);
          baseCtx.lineTo(x, y);
        }
      }
      baseCtx.stroke();
      baseCtx.globalAlpha = 1;

      // Land: one cached fill per coverage class, then a coastline. Geometry is drawn in projection
      // space through the context transform, so the vector render costs nothing per vertex.
      plane();
      baseCtx.fillStyle = p.landDim;
      baseCtx.fill(world.dimPath, 'evenodd');
      baseCtx.fillStyle = p.land;
      baseCtx.fill(world.supportedPath, 'evenodd');
      baseCtx.strokeStyle = p.landEdge;
      baseCtx.globalAlpha = 0.85;
      baseCtx.lineWidth = 1 / scale;
      baseCtx.stroke(world.coastPath);
      baseCtx.globalAlpha = 1;
      baseCtx.restore();
      s.baseCam = { ...cam };
      base.style.transform = '';
    };

    /** Selection glow, hover edge and result markers; cheap enough to run per interaction. */
    const drawOverlay = (cam: Camera) => {
      const p = s.palette;
      const world = s.world;
      const { w, h } = s.box;
      const dpr = s.dpr;
      if (!p || !world || w <= 0 || h <= 0) return;
      const scale = s.fit * cam.zoom;
      const c = centre();
      overlayCtx.setTransform(1, 0, 0, 1, 0, 0);
      overlayCtx.clearRect(0, 0, overlay.width, overlay.height);
      const plane = () =>
        overlayCtx.setTransform(
          dpr * scale,
          0,
          0,
          -dpr * scale,
          dpr * (c.x - cam.x * scale),
          dpr * (c.y + cam.y * scale),
        );
      overlayCtx.save();
      plane();
      // Ember fill with a soft glow: the one expressive mark on the map.
      const selected = props.current.selected;
      for (const shape of world.shapes) {
        const iso = shape.country.iso;
        if (!isHighlighted(iso)) continue;
        if (selected.has(iso)) {
          // Chosen countries carry the soft ember glow; a continent highlight is a flat fill so a
          // hover redraw never pays for fifty blurred shapes.
          overlayCtx.shadowColor = p.glow;
          overlayCtx.shadowBlur = 14 * dpr;
          overlayCtx.fillStyle = p.signal;
          overlayCtx.fill(shape.path, 'evenodd');
          overlayCtx.shadowBlur = 0;
        }
        overlayCtx.fillStyle = p.signal;
        overlayCtx.fill(shape.path, 'evenodd');
        overlayCtx.strokeStyle = p.signalDeep;
        overlayCtx.lineWidth = 1 / scale;
        overlayCtx.stroke(shape.path);
      }
      // The pointer's country gets an ink edge over its land fill.
      const hovered = s.hoverIso ? world.byIso.get(s.hoverIso) : null;
      if (hovered && !isHighlighted(hovered.country.iso)) {
        overlayCtx.fillStyle = alpha(p.ink, 0.08);
        overlayCtx.fill(hovered.path, 'evenodd');
        overlayCtx.strokeStyle = p.ink;
        overlayCtx.lineWidth = 1.4 / scale;
        overlayCtx.stroke(hovered.path);
      }
      overlayCtx.restore();

      // Result markers: small ember dots with a halo, in screen space so they stay crisp.
      overlayCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const selectedIso = props.current.selected;
      const candidates: LabelCandidate[] = [];
      for (const marker of props.current.markers ?? []) {
        const [mx, my] = toScreen(cam, ...equalEarth(marker.lng, marker.lat));
        if (mx < -20 || my < -20 || mx > w + 20 || my > h + 20) continue;
        overlayCtx.beginPath();
        overlayCtx.arc(mx, my, 7, 0, Math.PI * 2);
        overlayCtx.fillStyle = p.markerHalo;
        overlayCtx.fill();
        overlayCtx.beginPath();
        overlayCtx.arc(mx, my, 3.3, 0, Math.PI * 2);
        overlayCtx.fillStyle = p.signal;
        overlayCtx.fill();
        overlayCtx.lineWidth = 1.4;
        overlayCtx.strokeStyle = p.ocean;
        overlayCtx.stroke();
        if (!marker.label) continue;
        // The marker's own country decides whether it outranks the rest: a selected country, then
        // the hovered one. Everything else keeps the result rank the Finder passed in (its array
        // order), which the stable sort in placeLabels preserves.
        let iso = s.markerIso.get(marker);
        if (iso === undefined) {
          const [planeX, planeY] = equalEarth(marker.lng, marker.lat);
          iso = countryAt(world.countries, planeX, planeY)?.iso ?? null;
          s.markerIso.set(marker, iso);
        }
        const weight = iso === null ? 0 : selectedIso.has(iso) ? 2 : iso === s.hoverIso ? 1 : 0;
        candidates.push({ text: marker.label, x: mx, y: my, weight });
      }

      // Labels: one layout pass and one text pass, in the same overlay draw as the dots. Widths are
      // measured once per text (a cache) and the layout is pure, so pan and zoom never pay for it —
      // they only carry the last sharp overlay as a CSS transform.
      if (candidates.length > 0) {
        overlayCtx.font = LABEL_FONT;
        const measure = (text: string) => {
          const known = s.labelWidths.get(text);
          if (known !== undefined) return known;
          const width = overlayCtx.measureText(text).width;
          s.labelWidths.set(text, width);
          return width;
        };
        const placements = placeLabels(candidates, measure, { width: w, height: h }, {
          lineHeight: LABEL_LINE_HEIGHT,
          paddingX: LABEL_PADDING_X,
          gap: LABEL_GAP,
          margin: LABEL_MARGIN,
        });
        // Halo first, then ink: legible over ocean, land and an ember selected country alike.
        // Placements never overlap, so a label's halo cannot wash over another's text.
        overlayCtx.textAlign = 'left';
        overlayCtx.textBaseline = 'middle';
        overlayCtx.lineJoin = 'round';
        overlayCtx.lineWidth = 3;
        overlayCtx.strokeStyle = p.ocean;
        overlayCtx.fillStyle = p.ink;
        for (const label of placements) {
          const textY = label.y + label.height / 2;
          overlayCtx.strokeText(label.text, label.x, textY);
          overlayCtx.fillText(label.text, label.x, textY);
        }
      }
      s.overlayCam = { ...cam };
      overlay.style.transform = '';
    };

    /** The exact affine map from the camera a layer was drawn at to the live camera. */
    const transformFor = (from: Camera, to: Camera): string => {
      const sRatio = to.zoom / from.zoom;
      const scaleTo = s.fit * to.zoom;
      const c = centre();
      const tx = c.x + (from.x - to.x) * scaleTo - c.x * sRatio;
      const ty = c.y - (from.y - to.y) * scaleTo - c.y * sRatio;
      return `translate(${tx}px, ${ty}px) scale(${sRatio})`;
    };

    const applyTransforms = () => {
      if (s.baseCam) base.style.transform = transformFor(s.baseCam, s.cam);
      if (s.overlayCam) overlay.style.transform = transformFor(s.overlayCam, s.cam);
    };

    const redrawBase = () => {
      window.clearTimeout(s.settleTimer);
      s.settleTimer = 0;
      if (s.baseRaf) return;
      // Painting in a frame keeps the settle redraw off the event handler and makes it one
      // atomic repaint of both layers.
      s.baseRaf = requestAnimationFrame(() => {
        s.baseRaf = 0;
        if (!s.world || !s.palette) return;
        drawBase(s.cam);
        drawOverlay(s.cam);
      });
    };
    const redrawOverlay = () => {
      if (s.overlayRaf) return;
      s.overlayRaf = requestAnimationFrame(() => {
        s.overlayRaf = 0;
        if (!s.world || !s.palette) return;
        // Always painted at the live camera: selection and hover appear at once, and later camera
        // frames transform this sharper overlay along with the base.
        drawOverlay(s.cam);
      });
    };
    s.redrawBase = redrawBase;
    s.redrawOverlay = redrawOverlay;

    const scheduleSettle = (delay = SETTLE_MS) => {
      window.clearTimeout(s.settleTimer);
      s.settleTimer = window.setTimeout(() => {
        s.settleTimer = 0;
        if (s.dragging || s.pointers.size > 0) return;
        redrawBase();
      }, delay);
    };

    const frame = (now: number) => {
      s.raf = 0;
      const dt = s.lastFrame ? Math.min(64, now - s.lastFrame) : 16;
      s.lastFrame = now;
      const cam = s.cam;
      const target = s.target;
      const k = 1 - Math.exp(-dt / EASE_MS);
      cam.x += (target.x - cam.x) * k;
      cam.y += (target.y - cam.y) * k;
      cam.zoom += (target.zoom - cam.zoom) * k;
      const moving =
        Math.abs(target.x - cam.x) > 1e-4 ||
        Math.abs(target.y - cam.y) > 1e-4 ||
        Math.abs(target.zoom - cam.zoom) > 1e-4;
      if (moving) {
        applyTransforms();
        s.raf = requestAnimationFrame(frame);
      } else {
        cam.x = target.x;
        cam.y = target.y;
        cam.zoom = target.zoom;
        s.lastFrame = 0;
        redrawBase();
      }
    };

    const schedule = () => {
      // Reduced motion: a camera request lands instantly instead of easing.
      if (reduceRef.current) {
        s.cam = { ...s.target };
        s.baseCam = null;
        s.overlayCam = null;
        redrawBase();
        return;
      }
      if (s.raf) return;
      s.raf = requestAnimationFrame(frame);
    };
    s.schedule = schedule;

    const resizeCanvas = () => {
      const rect = el.getBoundingClientRect();
      const w = Math.max(1, Math.floor(rect.width));
      const h = Math.max(1, Math.floor(rect.height));
      const dpr = Math.min(window.devicePixelRatio || 1, PIXEL_RATIO_CAP);
      s.box = { w, h };
      s.dpr = dpr;
      // The map is centred on the working column, so it is fitted to that column: the rail never
      // covers a country, and the map keeps clear air around the dock side.
      const anchorRect = centerOn?.current?.getBoundingClientRect();
      s.fit = fitScale(
        anchorRect && anchorRect.width > 0 ? Math.min(w, anchorRect.width) : w,
        anchorRect && anchorRect.height > 0 ? Math.min(h, anchorRect.height) : h,
      );
      const pixelW = Math.round(w * dpr);
      const pixelH = Math.round(h * dpr);
      for (const canvas of [base, overlay]) {
        if (canvas.width !== pixelW || canvas.height !== pixelH) {
          canvas.width = pixelW;
          canvas.height = pixelH;
          canvas.style.width = `${w}px`;
          canvas.style.height = `${h}px`;
        }
        canvas.style.transform = '';
      }
      syncOffset();
      s.target = clampCamera(s.target);
      if (!s.intro) {
        s.intro = true;
        if (!reduceMotion) {
          // Arrive from slightly wide so the first paint settles into the fitted view.
          s.cam = { ...s.target, zoom: s.target.zoom * 0.94 };
          schedule();
        }
      }
      s.baseCam = null;
      s.overlayCam = null;
      redrawBase();
    };

    // The map's centre follows the working column, so the rail and dock never sit on the map's middle.
    const syncOffset = () => {
      const anchor = centerOn?.current ?? null;
      const next = { x: 0, y: 0 };
      if (anchor) {
        const a = anchor.getBoundingClientRect();
        const r = el.getBoundingClientRect();
        next.x = Math.round(a.left + a.width / 2 - (r.left + r.width / 2));
        next.y = Math.round(a.top + a.height / 2 - (r.top + r.height / 2));
      }
      if (next.x === s.offset.x && next.y === s.offset.y) return;
      s.offset = next;
      s.baseCam = null;
      s.overlayCam = null;
      redrawBase();
    };

    const resize = new ResizeObserver(resizeCanvas);
    resize.observe(el);
    const anchor = centerOn?.current ?? null;
    const offsetResize = new ResizeObserver(() => {
      syncOffset();
    });
    offsetResize.observe(el);
    if (anchor) offsetResize.observe(anchor);
    resizeCanvas();

    // Moving the window to a monitor with a different density changes `devicePixelRatio` while the
    // CSS box stays the same, so the ResizeObserver never fires and the canvas would keep the old
    // backing store. This watcher re-arms a `(resolution: Xdppx)` query and rebuilds the canvas at
    // the new density.
    const stopPixelRatioWatch = watchPixelRatio(window, resizeCanvas);

    const pointOf = (event: { clientX: number; clientY: number }): { px: number; py: number } => {
      // Measured against the container, never the canvas: while the camera moves the canvases carry
      // a CSS transform of the last sharp render, so their client rect is the transformed box and a
      // drag read against it would follow itself at half speed. The container is never transformed.
      const rect = el.getBoundingClientRect();
      return { px: event.clientX - rect.left, py: event.clientY - rect.top };
    };

    const hitCountry = (px: number, py: number): ProjectedCountry | null => {
      if (!s.world) return null;
      const [x, y] = toPlane(px, py);
      return countryAt(s.world.countries, x, y);
    };

    const updateHover = (px: number, py: number, clientX: number, clientY: number) => {
      if (!s.world || s.dragging) return;
      const country = hitCountry(px, py);
      const iso = country ? country.iso : null;
      const tooltip = tooltipRef.current;
      if (tooltip) {
        tooltip.style.left = `${clientX}px`;
        tooltip.style.top = `${clientY}px`;
      }
      base.style.cursor = iso ? 'pointer' : s.pointers.size > 0 ? 'grabbing' : 'grab';
      if (iso !== s.hoverIso) {
        s.hoverIso = iso;
        redrawOverlay();
        if (iso) {
          const lang = (props.current.uiLang ?? i18n.resolvedLanguage ?? 'en') as UiLang;
          setHoverLabel({ name: countryName(iso, lang), x: clientX, y: clientY });
        } else {
          setHoverLabel(null);
        }
      }
    };

    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0 && event.pointerType === 'mouse') return;
      base.setPointerCapture(event.pointerId);
      const { px, py } = pointOf(event);
      s.pointers.set(event.pointerId, { x: px, y: py });
      window.clearTimeout(s.settleTimer);
      s.settleTimer = 0;
      if (s.pointers.size === 1) {
        s.dragging = true;
        s.dragStart = { x: px, y: py, cam: { ...s.cam }, moved: 0 };
        base.style.cursor = 'grabbing';
      } else if (s.pointers.size === 2) {
        const [a, b] = [...s.pointers.values()];
        const distance = Math.hypot(a.x - b.x, a.y - b.y);
        const midX = (a.x + b.x) / 2;
        const midY = (a.y + b.y) / 2;
        const [ax, ay] = toPlane(midX, midY);
        s.dragging = false;
        s.dragStart = null;
        s.pinch = { distance: Math.max(1, distance), zoom: s.cam.zoom, anchorX: ax, anchorY: ay };
      }
    };

    const onPointerMove = (event: PointerEvent) => {
      const tracked = s.pointers.get(event.pointerId);
      const { px, py } = pointOf(event);
      if (tracked) {
        s.pointers.set(event.pointerId, { x: px, y: py });
        if (s.pinch && s.pointers.size === 2) {
          const [a, b] = [...s.pointers.values()];
          const distance = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
          const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
          const zoom = clamp((s.pinch.zoom * distance) / s.pinch.distance, MIN_ZOOM, MAX_ZOOM);
          const scale = s.fit * zoom;
          const c = centre();
          s.target = clampCamera({
            x: s.pinch.anchorX - (mid.x - c.x) / scale,
            y: s.pinch.anchorY + (mid.y - c.y) / scale,
            zoom,
          });
          s.cam = { ...s.target };
          applyTransforms();
          return;
        }
        if (s.dragging && s.dragStart) {
          const dx = px - s.dragStart.x;
          const dy = py - s.dragStart.y;
          s.dragStart.moved = Math.max(s.dragStart.moved, Math.hypot(dx, dy));
          const scale = s.fit * s.dragStart.cam.zoom;
          s.cam = clampCamera({
            x: s.dragStart.cam.x - dx / scale,
            y: s.dragStart.cam.y + dy / scale,
            zoom: s.dragStart.cam.zoom,
          });
          s.target = { ...s.cam };
          applyTransforms();
        }
        return;
      }
      updateHover(px, py, event.clientX, event.clientY);
    };

    const onPointerUp = (event: PointerEvent) => {
      const wasDragging = s.dragging;
      const drag = s.dragStart;
      s.pointers.delete(event.pointerId);
      if (base.hasPointerCapture(event.pointerId)) base.releasePointerCapture(event.pointerId);
      if (s.pointers.size < 2) s.pinch = null;
      if (s.pointers.size === 1) {
        // A finger stayed down after a pinch: resume panning from here.
        const [remaining] = [...s.pointers.values()];
        s.dragging = true;
        s.dragStart = { x: remaining.x, y: remaining.y, cam: { ...s.cam }, moved: CLICK_SLOP };
        return;
      }
      s.dragging = false;
      s.dragStart = null;
      base.style.cursor = 'grab';
      const { px, py } = pointOf(event);
      if (wasDragging && drag && drag.moved <= CLICK_SLOP) {
        const country = hitCountry(px, py);
        if (country) props.current.onToggleCountry(country.iso);
      }
      scheduleSettle();
    };

    const onPointerLeave = () => {
      if (s.dragging) return;
      if (s.hoverIso !== null) {
        s.hoverIso = null;
        setHoverLabel(null);
        redrawOverlay();
      }
      base.style.cursor = 'grab';
    };

    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const { px, py } = pointOf(event);
      const [anchorX, anchorY] = toPlane(px, py);
      const zoom = clamp(s.target.zoom * Math.exp(-event.deltaY * WHEEL_ZOOM), MIN_ZOOM, MAX_ZOOM);
      const scale = s.fit * zoom;
      const c = centre();
      s.target = clampCamera({
        x: anchorX - (px - c.x) / scale,
        y: anchorY + (py - c.y) / scale,
        zoom,
      });
      s.schedule();
    };

    const onDoubleClick = (event: MouseEvent) => {
      const { px, py } = pointOf(event);
      const [anchorX, anchorY] = toPlane(px, py);
      const zoom = clamp(s.target.zoom * 1.8, MIN_ZOOM, MAX_ZOOM);
      const scale = s.fit * zoom;
      const c = centre();
      s.target = clampCamera({
        x: anchorX - (px - c.x) / scale,
        y: anchorY + (py - c.y) / scale,
        zoom,
      });
      s.schedule();
    };

    const onKeyDown = (event: KeyboardEvent) => {
      const step = 40 / (s.fit * s.cam.zoom);
      const zoomStep = 1.25;
      if (event.key === '+' || event.key === '=') {
        s.target = clampCamera({ ...s.target, zoom: clamp(s.target.zoom * zoomStep, MIN_ZOOM, MAX_ZOOM) });
      } else if (event.key === '-' || event.key === '_') {
        s.target = clampCamera({ ...s.target, zoom: clamp(s.target.zoom / zoomStep, MIN_ZOOM, MAX_ZOOM) });
      } else if (event.key === 'ArrowLeft') s.target = clampCamera({ ...s.target, x: s.target.x - step });
      else if (event.key === 'ArrowRight') s.target = clampCamera({ ...s.target, x: s.target.x + step });
      else if (event.key === 'ArrowUp') s.target = clampCamera({ ...s.target, y: s.target.y + step });
      else if (event.key === 'ArrowDown') s.target = clampCamera({ ...s.target, y: s.target.y - step });
      else return;
      event.preventDefault();
      s.schedule();
    };

    base.addEventListener('pointerdown', onPointerDown);
    base.addEventListener('pointermove', onPointerMove);
    base.addEventListener('pointerup', onPointerUp);
    base.addEventListener('pointercancel', onPointerUp);
    base.addEventListener('pointerleave', onPointerLeave);
    base.addEventListener('wheel', onWheel, { passive: false });
    base.addEventListener('dblclick', onDoubleClick);
    base.addEventListener('keydown', onKeyDown);
    base.style.cursor = 'grab';

    return () => {
      resize.disconnect();
      offsetResize.disconnect();
      stopPixelRatioWatch();
      cancelAnimationFrame(s.raf);
      cancelAnimationFrame(s.baseRaf);
      cancelAnimationFrame(s.overlayRaf);
      window.clearTimeout(s.settleTimer);
      s.raf = 0;
      s.baseRaf = 0;
      s.overlayRaf = 0;
      s.settleTimer = 0;
      base.removeEventListener('pointerdown', onPointerDown);
      base.removeEventListener('pointermove', onPointerMove);
      base.removeEventListener('pointerup', onPointerUp);
      base.removeEventListener('pointercancel', onPointerUp);
      base.removeEventListener('pointerleave', onPointerLeave);
      base.removeEventListener('wheel', onWheel);
      base.removeEventListener('dblclick', onDoubleClick);
      base.removeEventListener('keydown', onKeyDown);
      s.world = null;
      s.baseCam = null;
      s.overlayCam = null;
      s.pointers.clear();
      // The effect must be re-entrant: a development remount (StrictMode runs mount, cleanup,
      // mount again) replays it, and the arrival ease belongs to the mount, not to the instance.
      s.intro = false;
    };
    // The renderer is built once; props are read through refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Load the same country geometry the globe uses, then build the cached paths.
  useEffect(() => {
    let cancelled = false;
    loadCountries()
      .then((features) => {
        if (cancelled) return;
        const s = state.current;
        s.features = features;
        s.world = buildWorld(features);
        s.redrawBase();
        setGeometryReady(true);
      })
      .catch((err: unknown) => {
        if (!cancelled) console.error('Failed to load the 2D map geometry', err);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Theme: re-read the live tokens and repaint.
  useEffect(() => {
    state.current.palette = readMapPalette(theme);
    state.current.redrawBase();
  }, [theme]);

  // Selection and continent highlight only touch the cheap overlay.
  useEffect(() => {
    state.current.redrawOverlay();
  }, [selected, highlightContinent]);

  // Result markers.
  useEffect(() => {
    state.current.redrawOverlay();
  }, [markers]);

  // Focus a country from the list (hover or the picker's focus).
  useEffect(() => {
    const s = state.current;
    if (!focusCountry || !geometryReady || !s.features.length) return;
    const view = viewForCountry(focusCountry, s.features);
    if (!view) return;
    const [x, y] = equalEarth(view.lng, view.lat);
    s.target = { x, y, zoom: zoomForAltitude(view.altitude) };
    if (reduceMotion) {
      s.cam = { ...s.target };
      s.baseCam = null;
      s.overlayCam = null;
      s.redrawBase();
    } else {
      s.schedule();
    }
  }, [focusCountry, reduceMotion, geometryReady]);

  // Camera requests from the country/continent picker.
  useEffect(() => {
    if (!flyTo) return;
    const s = state.current;
    const [x, y] = equalEarth(flyTo.lng, flyTo.lat);
    s.target = { x, y, zoom: zoomForAltitude(flyTo.altitude) };
    if (reduceMotion) {
      s.cam = { ...s.target };
      s.baseCam = null;
      s.overlayCam = null;
      s.redrawBase();
    } else {
      s.schedule();
    }
  }, [flyTo, reduceMotion]);

  // Reduced motion: settle any running easing immediately.
  useEffect(() => {
    if (!reduceMotion) return;
    const s = state.current;
    s.cam = { ...s.target };
    s.baseCam = null;
    s.overlayCam = null;
    s.redrawBase();
  }, [reduceMotion]);

  return (
    <div
      ref={containerRef}
      className={cn('relative', fill ? 'size-full' : 'aspect-square w-full')}
      aria-label={t('globe.decoration')}
      role="img"
      data-map-view="2d"
    >
      <canvas
        ref={baseRef}
        tabIndex={0}
        className="absolute inset-0 touch-none outline-none [transform-origin:0_0] [will-change:transform] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-signal"
        aria-label={t('globe.decoration')}
      />
      <canvas
        ref={overlayRef}
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 [transform-origin:0_0] [will-change:transform]"
      />
      {hoverLabel && (
        <div
          ref={tooltipRef}
          role="presentation"
          className="pointer-events-none fixed z-20 -translate-y-[calc(100%+14px)] whitespace-nowrap rounded-popover border border-hairline bg-panel px-2.5 py-1 text-xs font-medium text-foreground shadow-float"
          style={{ left: hoverLabel.x, top: hoverLabel.y }}
        >
          {hoverLabel.name}
        </div>
      )}
    </div>
  );
}
