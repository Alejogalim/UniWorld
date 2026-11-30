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
  rafTimes: number[][];
  costs: [number, number][];
  marks: Record<string, number>;
  firstClear: number | null;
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
    `({ clearTimes: window.__perf.clearTimes.slice(), rafTimes: window.__perf.rafTimes.slice(), costs: window.__perf.costs.slice(), marks: { ...window.__perf.marks }, firstClear: window.__perf.firstClear })`,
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
      const dockShot = `${OUT}/${snapshot}-${theme}-dock.png`;
      await screenshot(cdp, dockShot);
      shots.push(dockShot);
      step('dock screenshot');
    }

    return {
      theme,
      idle,
      drag: dragResult,
      dragThrottled: throttledResult,
      finderFirstFrameMs: opened.finderFirstFrameMs,
      fcpMs: opened.fcpMs,
      screenshots: shots,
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
