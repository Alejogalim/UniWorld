/**
 * Frame-time harness for the Finder globe (master plan W1.A).
 *
 * Runs the real UI in headless Chromium, drives it through the DevTools protocol and writes
 * numbers + screenshots. No app code is changed: the injection only mocks Tauri IPC and
 * counts WebGL frames.
 *
 *   VITE_STUB=1 bun run dev                     # port 1420
 *   bun scripts/perf/measure.ts --label before  # --gl=gpu|swiftshader, --light|--dark
 *
 * Headless stops issuing frames when nothing asks for them, so every run keeps a screencast
 * open: that is also the honest "frames presented" counter. A frame's cost is measured from
 * the rAF callback start to gl.finish(), so GPU work is included (the same shape of number as
 * the 10.3 -> 3.0 ms benchmark in the plan).
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { launchChromium, openPage, type Cdp } from './cdp';

const URL_APP = 'http://localhost:1420/';
const OUT = '.plans/perf';
const IDLE_MS = 5000;
const DRAG_STEPS = 40;
const DRAG_STEP_MS = 16;
const VIEWPORT = { width: 1440, height: 900 };

interface ThemeRun {
  theme: 'light' | 'dark';
  idle: {
    seconds: number;
    globeFrames: number;
    presentedFrames: number;
    rafFrames: number;
    mainThreadMs: number;
    mainThreadPct: number;
  };
  drag: DragStats;
  dragThrottled: DragStats;
  finderFirstFrameMs: number;
  fcpMs: number | null;
  screenshots: string[];
  /** The 2D Equal Earth map, measured after the 3D pass in the same page. */
  map2d: Map2DRun;
}

interface Map2DRun {
  /** Click on the 2D segment -> first canvas repaint. */
  firstFrameMs: number;
  idle: {
    seconds: number;
    canvasFrames: number;
    presentedFrames: number;
    mainThreadMs: number;
    mainThreadPct: number;
  };
  /** Wheel zoom + drag pan at 1x CPU. */
  panZoom: MapInteractionStats;
  /** The same interactions at 4x CPU throttle. */
  panZoomThrottled: MapInteractionStats;
  screenshots: string[];
}

interface DragStats {
  globeFrames: number;
  presentedFrames: number;
  /** Cost of a frame that drew, rAF start -> gl.finish(): the number the plan targets. */
  costP50: number;
  costP95: number;
  costMean: number;
  /** Interval between globe frames: the cadence the user sees. */
  intervalP50: number;
  intervalP95: number;
}

interface RunResult {
  label: string;
  capturedAt: string;
  environment: string;
  build: string;
  runs: ThemeRun[];
  still?: ThemeRun['idle'];
}

interface Sample {
  clearTimes: number[];
  frames2d: number[];
  rafTimes: number[][];
  rafCosts: [number, number][];
  costs: [number, number][];
  costs2d: [number, number][];
  marks: Record<string, number>;
  firstClear: number | null;
}

interface MapInteractionStats {
  /** rAF frames delivered while the interaction ran: the cadence the student sees. */
  frames: number;
  presentedFrames: number;
  /** Main-thread cost of one animation frame (the map's own handler + the harness callback). */
  frameCostP50: number;
  frameCostP95: number;
  frameCostMean: number;
  frameIntervalP50: number;
  frameIntervalP95: number;
  /** Canvas repaints inside the window (settle redraws) and their cost. */
  redraws: number;
  redrawCostP50: number;
  redrawCostP95: number;
}

const args = process.argv.slice(2);
/** Accepts both `--name=value` and `--name value`. */
const argValue = (name: string) => {
  const inline = args.find((a) => a.startsWith(`--${name}=`));
  if (inline) return inline.slice(name.length + 3);
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
};
const label = argValue('label') ?? 'run';
const gl: 'gpu' | 'swiftshader' = argValue('gl') === 'swiftshader' ? 'swiftshader' : 'gpu';
const onlyTheme = args.includes('--dark') ? 'dark' : args.includes('--light') ? 'light' : null;
const snapshot = `${label}-${gl}`;
const injectSource = await Bun.file(new URL('./inject.js', import.meta.url)).text();

const round = (n: number) => Math.round(n * 100) / 100;
const log = (line: string) => console.error(line);

async function evaluate<T>(cdp: Cdp, expression: string): Promise<T> {
  const res = await cdp.send<{ result: { value: T }; exceptionDetails?: unknown }>('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (res.exceptionDetails) throw new Error(`evaluate failed: ${JSON.stringify(res.exceptionDetails).slice(0, 400)}`);
  return res.result.value;
}

async function waitFor(cdp: Cdp, expression: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await evaluate<boolean>(cdp, `Boolean(${expression})`)) return;
    await Bun.sleep(50);
  }
  throw new Error(`timed out waiting for ${expression}`);
}

async function metrics(cdp: Cdp): Promise<Map<string, number>> {
  const res = await cdp.send<{ metrics: { name: string; value: number }[] }>('Performance.getMetrics');
  return new Map(res.metrics.map((m) => [m.name, m.value]));
}

function sample(cdp: Cdp): Promise<Sample> {
  return evaluate<Sample>(
    cdp,
    `({ clearTimes: window.__perf.clearTimes.slice(), frames2d: window.__perf.frames2d.slice(), rafTimes: window.__perf.rafTimes.slice(), rafCosts: window.__perf.rafCosts.slice(), costs: window.__perf.costs.slice(), costs2d: window.__perf.costs2d.slice(), marks: { ...window.__perf.marks }, firstClear: window.__perf.firstClear })`,
  );
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
}

function dragStats(s: Sample, from: number, to: number, presented: number): DragStats {
  const frames = s.clearTimes.filter((t) => t >= from && t <= to);
  const intervals: number[] = [];
  for (let i = 1; i < frames.length; i += 1) intervals.push(frames[i] - frames[i - 1]);
  const costs = s.costs.filter(([t]) => t >= from && t <= to).map(([, ms]) => ms);
  return {
    globeFrames: frames.length,
    presentedFrames: presented,
    costP50: round(percentile(costs, 50)),
    costP95: round(percentile(costs, 95)),
    costMean: round(costs.reduce((a, b) => a + b, 0) / Math.max(1, costs.length)),
    intervalP50: round(percentile(intervals, 50)),
    intervalP95: round(percentile(intervals, 95)),
  };
}

/** 2D interaction stats: frame cost and cadence, plus the vector redraws that happened. */
function mapStats(s: Sample, from: number, to: number, presented: number): MapInteractionStats {
  const frameTimes = s.rafTimes.filter(([t]) => t >= from && t <= to).map(([t]) => t);
  const intervals: number[] = [];
  for (let i = 1; i < frameTimes.length; i += 1) intervals.push(frameTimes[i] - frameTimes[i - 1]);
  const frameCosts = s.rafCosts.filter(([t]) => t >= from && t <= to).map(([, ms]) => ms);
  const redrawCosts = s.costs2d.filter(([t]) => t >= from && t <= to).map(([, ms]) => ms);
  const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / Math.max(1, values.length);
  return {
    frames: frameTimes.length,
    presentedFrames: presented,
    frameCostP50: round(percentile(frameCosts, 50)),
    frameCostP95: round(percentile(frameCosts, 95)),
    frameCostMean: round(mean(frameCosts)),
    frameIntervalP50: round(percentile(intervals, 50)),
    frameIntervalP95: round(percentile(intervals, 95)),
    redraws: s.frames2d.filter((t) => t >= from && t <= to).length,
    redrawCostP50: round(percentile(redrawCosts, 50)),
    redrawCostP95: round(percentile(redrawCosts, 95)),
  };
}

/** Counts frames the compositor actually presented, via a low-quality screencast. */
class FrameCounter {
  presented = 0;
  private active = false;

  constructor(private cdp: Cdp) {}

  async start(): Promise<void> {
    this.active = true;
    this.cdp.on('Page.screencastFrame', (params) => {
      if (!this.active) return;
      this.presented += 1;
      void this.cdp.send('Page.screencastFrameAck', { sessionId: params.sessionId }).catch(() => undefined);
    });
    await this.cdp.send('Page.startScreencast', { format: 'jpeg', quality: 30, maxWidth: 960, everyNthFrame: 1 });
  }

  async stop(): Promise<void> {
    this.active = false;
    await this.cdp.send('Page.stopScreencast').catch(() => undefined);
  }
}

async function drag(cdp: Cdp, from: { x: number; y: number }, to: { x: number; y: number }) {
  // Move onto the globe first: the scene wakes from idle on the first pointer event, and that first frame
  // carries the GPU wake-up. It is not part of the drag.
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x, y: from.y });
  await Bun.sleep(150);
  const startedAt = await evaluate<number>(cdp, 'performance.now()');
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from.x, y: from.y, button: 'left', buttons: 1, clickCount: 1 });
  for (let i = 1; i <= DRAG_STEPS; i += 1) {
    await Bun.sleep(DRAG_STEP_MS);
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: Math.round(from.x + ((to.x - from.x) * i) / DRAG_STEPS),
      y: Math.round(from.y + ((to.y - from.y) * i) / DRAG_STEPS),
      button: 'left',
      buttons: 1,
    });
  }
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to.x, y: to.y, button: 'left', buttons: 0, clickCount: 1 });
  const endedAt = await evaluate<number>(cdp, 'performance.now()');
  return { startedAt, endedAt };
}

async function screenshot(cdp: Cdp, path: string): Promise<void> {
  const res = await cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'png' });
  await writeFile(path, Buffer.from(res.data, 'base64'));
}

async function openFinder(cdp: Cdp): Promise<{ finderFirstFrameMs: number; fcpMs: number | null }> {
  await evaluate(cdp, `window.__perf.mark('finderClick')`);
  await evaluate(cdp, `document.querySelector('a[href="/finder"]').click()`);
  await waitFor(cdp, 'window.__perf.firstClear !== null');
  const m = await evaluate<{ firstClear: number; click: number; fcp: number | null }>(
    cdp,
    `(() => {
      const paint = performance.getEntriesByName('first-contentful-paint')[0];
      return { firstClear: window.__perf.firstClear, click: window.__perf.marks.finderClick, fcp: paint ? paint.startTime : null };
    })()`,
  );
  return { finderFirstFrameMs: round(m.firstClear - m.click), fcpMs: m.fcp === null ? null : round(m.fcp) };
}

async function prepare(
  base: string,
  media: { colorScheme: 'light' | 'dark'; reducedMotion: boolean },
): Promise<{ cdp: Cdp; id: string; frames: FrameCounter }> {
  const { cdp, id } = await openPage(base);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Performance.enable');
  // Headless marks the window hidden after a few seconds, which pauses rAF and page animation.
  // Emulate a focused, visible window: the state a user actually looks at.
  await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await cdp.send('Emulation.setEmulatedMedia', {
    features: [
      { name: 'prefers-color-scheme', value: media.colorScheme },
      ...(media.reducedMotion ? [{ name: 'prefers-reduced-motion', value: 'reduce' }] : []),
    ],
  });
  await cdp.send('Emulation.setDeviceMetricsOverride', { ...VIEWPORT, deviceScaleFactor: 1, mobile: false });
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: injectSource });
  const frames = new FrameCounter(cdp);
  await frames.start();
  await cdp.send('Page.navigate', { url: URL_APP });
  await waitFor(cdp, `document.querySelector('a[href="/finder"]')`, 30_000);
  return { cdp, id, frames };
}

async function close(base: string, cdp: Cdp, id: string): Promise<void> {
  cdp.close();
  await fetch(`${base}/json/close/${id}`).catch(() => undefined);
}

/** Switches the Finder to 2D and measures first frame, idle, and pan/zoom at 1x and 4x. */
async function runMap2D(
  cdp: Cdp,
  frames: FrameCounter,
  theme: 'light' | 'dark',
  step: (name: string) => void,
): Promise<Map2DRun> {
  const beforeSwitch = await evaluate<number>(cdp, 'window.__perf.costs2d.length');
  const marked = await evaluate<number | null>(
    cdp,
    `(() => {
      const radios = [...document.querySelectorAll('[role="radiogroup"] [role="radio"]')];
      const two = radios.find((el) => el.textContent?.trim() === '2D');
      if (!two) return null;
      window.__perf.mark('map2dClick');
      two.click();
      return window.__perf.marks.map2dClick;
    })()`,
  );
  if (marked === null) throw new Error('2D toggle not found');
  await waitFor(cdp, `window.__perf.costs2d.length > ${beforeSwitch}`, 25_000);
  await Bun.sleep(1400); // the first frame, the geometry upload and the short intro settle
  const firstFrameMs = await evaluate<number>(
    cdp,
    `(() => {
      const hit = window.__perf.costs2d.find(([t]) => t >= window.__perf.marks.map2dClick);
      return hit ? Math.round((hit[0] - window.__perf.marks.map2dClick) * 100) / 100 : -1;
    })()`,
  );
  step(`2D first frame ${firstFrameMs}ms`);

  // Fold the dock away and rest the pointer on the map for a clean idle shot.
  await cdp.send('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: Math.round(VIEWPORT.width * 0.55),
    y: Math.round(VIEWPORT.height * 0.45),
  });
  await Bun.sleep(1100);
  await dismissHint(cdp);
  const idleShot = `${OUT}/${snapshot}-${theme}-2d-idle.png`;
  await screenshot(cdp, idleShot);

  // Select a country with a real click on the map: the ember fill and its soft glow.
  await cdp.send('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: Math.round(VIEWPORT.width * 0.47),
    y: Math.round(VIEWPORT.height * 0.55),
    button: 'left',
    buttons: 1,
    clickCount: 1,
  });
  await cdp.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: Math.round(VIEWPORT.width * 0.47),
    y: Math.round(VIEWPORT.height * 0.55),
    button: 'left',
    buttons: 0,
    clickCount: 1,
  });
  await Bun.sleep(500);
  const selectedShot = `${OUT}/${snapshot}-${theme}-2d-selected.png`;
  await screenshot(cdp, selectedShot);
  await dismissHint(cdp);
  // Click the same country again to clear the selection before the pan/zoom pass.
  await cdp.send('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: Math.round(VIEWPORT.width * 0.47),
    y: Math.round(VIEWPORT.height * 0.55),
    button: 'left',
    buttons: 1,
    clickCount: 1,
  });
  await cdp.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: Math.round(VIEWPORT.width * 0.47),
    y: Math.round(VIEWPORT.height * 0.55),
    button: 'left',
    buttons: 0,
    clickCount: 1,
  });
  await Bun.sleep(800);

  // Idle: a canvas that redraws only on change must present zero frames.
  await evaluate(cdp, `window.__perf.frames2d.length = 0; window.__perf.costs2d.length = 0; true`);
  const presentedBefore = frames.presented;
  const cpuBefore = await metrics(cdp);
  await Bun.sleep(IDLE_MS);
  const cpuAfter = await metrics(cdp);
  const idleSample = await sample(cdp);
  const taskDelta = (cpuAfter.get('TaskDuration') ?? 0) - (cpuBefore.get('TaskDuration') ?? 0);
  const idle = {
    seconds: IDLE_MS / 1000,
    canvasFrames: idleSample.frames2d.length,
    presentedFrames: frames.presented - presentedBefore,
    mainThreadMs: round(taskDelta * 1000),
    mainThreadPct: round((taskDelta / (IDLE_MS / 1000)) * 100),
  };
  step(`2D idle: canvas ${idle.canvasFrames} presented ${idle.presentedFrames} main ${idle.mainThreadPct}%`);

  const centre = { x: Math.round(VIEWPORT.width * 0.55), y: Math.round(VIEWPORT.height * 0.45) };
  const target = { x: centre.x - 160, y: centre.y + 110 };

  // Zoom first (the world fit is clamped against panning), then drag across the zoomed map.
  const before1 = frames.presented;
  const start1 = await evaluate<number>(cdp, 'performance.now()');
  await wheel(cdp, centre, -240, 3);
  await Bun.sleep(350);
  await drag(cdp, centre, target);
  const end1 = await evaluate<number>(cdp, 'performance.now()');
  const after1 = frames.presented;
  const panZoom = mapStats(await sample(cdp), start1, end1, after1 - before1);
  step(`2D pan/zoom: ${panZoom.frames} frames, cost p95 ${panZoom.frameCostP95}ms, interval p95 ${panZoom.frameIntervalP95}ms, redraws ${panZoom.redraws}`);

  await Bun.sleep(700);
  await dismissHint(cdp);
  const dockPill = await evaluate<{ x: number; y: number } | null>(
    cdp,
    `(() => { const el = document.querySelector('button[aria-controls="finder-dock"]'); if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`,
  );
  const shots = [idleShot, selectedShot];
  if (dockPill) {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: dockPill.x, y: dockPill.y });
    await Bun.sleep(700);
    await dismissHint(cdp);
    const dockShot = `${OUT}/${snapshot}-${theme}-2d-dock.png`;
    await screenshot(cdp, dockShot);
    shots.push(dockShot);
    step('2D dock screenshot');
  }
  // Fold the dock away before the throttled pass, so the pointer is over the map.
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: centre.x, y: centre.y });
  await Bun.sleep(1000);

  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  const before2 = frames.presented;
  const start2 = await evaluate<number>(cdp, 'performance.now()');
  await wheel(cdp, centre, 240, 2);
  await Bun.sleep(300);
  await drag(cdp, { x: target.x, y: target.y }, centre);
  const end2 = await evaluate<number>(cdp, 'performance.now()');
  const after2 = frames.presented;
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  const panZoomThrottled = mapStats(await sample(cdp), start2, end2, after2 - before2);
  step(`2D pan/zoom 4x: ${panZoomThrottled.frames} frames, cost p95 ${panZoomThrottled.frameCostP95}ms, interval p95 ${panZoomThrottled.frameIntervalP95}ms, redraws ${panZoomThrottled.redraws}`);

  return { firstFrameMs, idle, panZoom, panZoomThrottled, screenshots: shots };
}

/** A wheel notch over the map: the 2D map zooms on the wheel, anchored at the pointer. */
async function wheel(cdp: Cdp, at: { x: number; y: number }, deltaY: number, times = 1): Promise<void> {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y });
  for (let i = 0; i < times; i += 1) {
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      x: at.x,
      y: at.y,
      deltaX: 0,
      deltaY,
    });
    await Bun.sleep(60);
  }
}

/** The perf suggestion is a one-time overlay; keep screenshots of the map itself clean. */
async function dismissHint(cdp: Cdp): Promise<void> {
  await evaluate(
    cdp,
    `(() => { const el = document.querySelector('[data-perf-hint] button[aria-label]'); if (!el) return false; el.click(); return true; })()`,
  );
}

async function runTheme(base: string, theme: 'light' | 'dark'): Promise<ThemeRun> {
  const { cdp, id, frames } = await prepare(base, { colorScheme: theme, reducedMotion: false });
  const t0 = performance.now();
  const step = (name: string) => log(`[${theme} +${Math.round(performance.now() - t0)}ms] ${name}`);
  try {
    step('app ready');
    const opened = await openFinder(cdp);
    step(`globe first frame ${opened.finderFirstFrameMs}ms`);
    // Arrival spin, geometry upload and first paint settle before measuring idle.
    await Bun.sleep(3000);

    await evaluate(cdp, `window.__perf.clearTimes.length = 0; window.__perf.rafTimes.length = 0; window.__perf.costs.length = 0; true`);
    const presentedBefore = frames.presented;
    const rafBefore = await evaluate<number>(cdp, 'window.__perf.rafTimes.length');
    const cpuBefore = await metrics(cdp);
    await Bun.sleep(IDLE_MS);
    const cpuAfter = await metrics(cdp);
    const idleSample = await sample(cdp);
    const presentedIdle = frames.presented - presentedBefore;
    const taskDelta = (cpuAfter.get('TaskDuration') ?? 0) - (cpuBefore.get('TaskDuration') ?? 0);
    const idle = {
      seconds: IDLE_MS / 1000,
      globeFrames: idleSample.clearTimes.length,
      presentedFrames: presentedIdle,
      rafFrames: idleSample.rafTimes.length - rafBefore,
      mainThreadMs: round(taskDelta * 1000),
      mainThreadPct: round((taskDelta / (IDLE_MS / 1000)) * 100),
    };
    step(`idle: globe ${idle.globeFrames} presented ${idle.presentedFrames} main ${idle.mainThreadPct}%`);

    const shots: string[] = [];
    const idleShot = `${OUT}/${snapshot}-${theme}-idle.png`;
    await screenshot(cdp, idleShot);
    shots.push(idleShot);

    const centre = { x: Math.round(VIEWPORT.width * 0.6), y: Math.round(VIEWPORT.height * 0.45) };
    const target = { x: centre.x - 150, y: centre.y + 90 };

    const before = frames.presented;
    const window1 = await drag(cdp, centre, target);
    const after1 = frames.presented;
    const dragSample = await sample(cdp);
    const dragResult = dragStats(dragSample, window1.startedAt, window1.endedAt, after1 - before);
    step(`drag: globe ${dragResult.globeFrames} cost p95 ${dragResult.costP95}ms`);

    await Bun.sleep(700);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    const before2 = frames.presented;
    const window2 = await drag(cdp, { x: target.x, y: target.y }, centre);
    const after2 = frames.presented;
    const throttledSample = await sample(cdp);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    const throttledResult = dragStats(throttledSample, window2.startedAt, window2.endedAt, after2 - before2);
    step(`drag 4x: globe ${throttledResult.globeFrames} cost p95 ${throttledResult.costP95}ms`);

    await Bun.sleep(400);
    const pill = await evaluate<{ x: number; y: number } | null>(
      cdp,
      `(() => { const el = document.querySelector('button[aria-controls="finder-dock"]'); if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`,
    );
    if (pill) {
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pill.x, y: pill.y });
      await Bun.sleep(700);
      await dismissHint(cdp);
      const dockShot = `${OUT}/${snapshot}-${theme}-dock.png`;
      await screenshot(cdp, dockShot);
      shots.push(dockShot);
      step('dock screenshot');
    }

    // --- 2D map --------------------------------------------------------------------
    await dismissHint(cdp);
    const twoD = await runMap2D(cdp, frames, theme, step);
    shots.push(...twoD.screenshots);

    return {
      theme,
      idle,
      drag: dragResult,
      dragThrottled: throttledResult,
      finderFirstFrameMs: opened.finderFirstFrameMs,
      fcpMs: opened.fcpMs,
      screenshots: shots,
      map2d: twoD,
    };
  } finally {
    await close(base, cdp, id);
  }
}

/** Reduced motion: no twinkles, no globe spin. Shows what the app paints when nothing should move. */
async function runStill(base: string): Promise<ThemeRun['idle']> {
  const { cdp, id, frames } = await prepare(base, { colorScheme: 'dark', reducedMotion: true });
  try {
    await openFinder(cdp);
    await Bun.sleep(2500);
    await evaluate(cdp, `window.__perf.clearTimes.length = 0; window.__perf.rafTimes.length = 0; true`);
    const presentedBefore = frames.presented;
    const rafBefore = await evaluate<number>(cdp, 'window.__perf.rafTimes.length');
    const cpuBefore = await metrics(cdp);
    await Bun.sleep(IDLE_MS);
    const cpuAfter = await metrics(cdp);
    const s = await sample(cdp);
    const taskDelta = (cpuAfter.get('TaskDuration') ?? 0) - (cpuBefore.get('TaskDuration') ?? 0);
    return {
      seconds: IDLE_MS / 1000,
      globeFrames: s.clearTimes.length,
      presentedFrames: frames.presented - presentedBefore,
      rafFrames: s.rafTimes.length - rafBefore,
      mainThreadMs: round(taskDelta * 1000),
      mainThreadPct: round((taskDelta / (IDLE_MS / 1000)) * 100),
    };
  } finally {
    await close(base, cdp, id);
  }
}

async function gitBuild(): Promise<string> {
  const head = Bun.spawnSync({ cmd: ['git', 'rev-parse', '--short', 'HEAD'], stdout: 'pipe' }).stdout.toString().trim();
  const dirty = Bun.spawnSync({ cmd: ['git', 'status', '--porcelain'], stdout: 'pipe' }).stdout.toString().trim();
  return `${head}${dirty ? '+dirty' : ''}`;
}

async function main(): Promise<void> {
  await mkdir(OUT, { recursive: true });
  const browser = await launchChromium({ ...VIEWPORT, port: 9411, gl });
  try {
    const runs: ThemeRun[] = [];
    const themes: ('light' | 'dark')[] = onlyTheme ? [onlyTheme] : ['light', 'dark'];
    for (const theme of themes) runs.push(await runTheme(browser.base, theme));
    const still = onlyTheme ? undefined : await runStill(browser.base);
    const result: RunResult = {
      label,
      capturedAt: new Date().toISOString(),
      environment:
        gl === 'gpu'
          ? `${VIEWPORT.width}x${VIEWPORT.height} @1x, ANGLE/OpenGL on NVIDIA RTX 5070, headless Chromium`
          : `${VIEWPORT.width}x${VIEWPORT.height} @1x, SwiftShader (software), headless Chromium`,
      build: await gitBuild(),
      runs,
      ...(still ? { still } : {}),
    };
    await writeFile(`${OUT}/${snapshot}.json`, `${JSON.stringify(result, null, 2)}\n`);
    log(JSON.stringify(result, null, 2));
  } finally {
    browser.kill();
  }
}

await main();
