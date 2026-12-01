/**
 * Interaction harness: keystroke-to-frame latency, React commits per keystroke, navigation cost and
 * idle main-thread load for the four screens the student moves between.
 *
 *   bun scripts/perf/interaction.ts --label before --url=http://localhost:4173/ [--gl=swiftshader] [--throttle=4]
 *
 * It drives the real UI in headless Chromium over CDP. `interaction-inject.js` mocks the Tauri IPC
 * (one saved profile, a short counselor conversation) and installs a React DevTools hook, so the
 * development build reports every commit it makes. No app code is changed for the measurement.
 *
 * Definitions (they are what the numbers mean):
 *  - key latency = keydown handler -> start of the next animation frame. That frame is the one that
 *    paints the glyph, so it is the keystroke-to-paint latency minus compositor latency.
 *  - commits/keystroke = committed React roots per key; rendered/keystroke = fibres that rendered
 *    in those commits (PerformedWork). Both need a development build; production reports 0.
 *  - idle main thread = Performance.getMetrics TaskDuration delta / wall time.
 *  - navigation = click -> the first frame in which the previous screen's root is gone from <main>
 *    and new content is at the content centre (so the fade-out and mount are all inside it).
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { launchChromium, openPage, type Cdp } from './cdp';

const args = process.argv.slice(2);
const argValue = (name: string) => {
  const inline = args.find((a) => a.startsWith(`--${name}=`));
  if (inline) return inline.slice(name.length + 3);
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
};

const label = argValue('label') ?? 'run';
const gl: 'gpu' | 'swiftshader' = argValue('gl') === 'swiftshader' ? 'swiftshader' : 'gpu';
const url = argValue('url') ?? 'http://localhost:4173/';
const throttle = Number(argValue('throttle') ?? '1') || 1;
const OUT = new URL('../../.plans/perf', import.meta.url).pathname;
const VIEWPORT = { width: 1440, height: 900 };
const injectSource = await Bun.file(new URL('./interaction-inject.js', import.meta.url)).text();

const round = (n: number) => Math.round(n * 10) / 10;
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

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

async function metrics(cdp: Cdp): Promise<Map<string, number>> {
  const res = await cdp.send<{ metrics: { name: string; value: number }[] }>('Performance.getMetrics');
  return new Map(res.metrics.map((m) => [m.name, m.value]));
}

/** Main-thread busy share over a quiet window, from the renderer's own task accounting. */
async function idleMainThread(cdp: Cdp, ms = 3000): Promise<number> {
  const before = await metrics(cdp);
  await Bun.sleep(ms);
  const after = await metrics(cdp);
  const tasks = (after.get('TaskDuration') ?? 0) - (before.get('TaskDuration') ?? 0);
  return Math.round((tasks / (ms / 1000)) * 1000) / 10;
}

async function screenshot(cdp: Cdp, name: string): Promise<string> {
  const path = `${OUT}/${name}.png`;
  const res = await cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'png' });
  await writeFile(path, Buffer.from(res.data, 'base64'));
  return path;
}

interface TypingResult {
  target: string;
  keys: number;
  p50: number;
  p95: number;
  max: number;
  /** Committed React roots per keystroke. Development builds only; production reports 0. */
  commitsPerKey: number;
  /** Where the renderer's samples went during the 20 keystrokes (top self time). */
  hot: { fn: string; ms: number }[];
}

/** Clears an input through React's own onChange, then types `keys` characters into it. */
async function typeInto(
  cdp: Cdp,
  selector: string,
  target: string,
  keys = 20,
  gapMs = 110,
): Promise<TypingResult> {
  await evaluate(
    cdp,
    `(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) throw new Error('no element for ' + ${JSON.stringify(selector)});
      el.focus();
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
      setter.call(el, '');
      el.dispatchEvent(new Event('input', { bubbles: true }));
      window.__typing.samples = [];
      window.__typing.active = true;
      window.__commits.count = 0;
    })()`,
  );
  await Bun.sleep(200);
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.setSamplingInterval', { interval: 200 });
  await cdp.send('Profiler.start');
  const alphabet = 'abcdefghijklmnopqrstuvwxyz';
  for (let i = 0; i < keys; i += 1) {
    const ch = alphabet[i % alphabet.length];
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      text: ch,
      unmodifiedText: ch,
      key: ch,
      code: `Key${ch.toUpperCase()}`,
    });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch, code: `Key${ch.toUpperCase()}` });
    await Bun.sleep(gapMs);
  }
  await Bun.sleep(400);
  const profiled = await cdp.send<{
    profile: {
      startTime: number;
      endTime: number;
      samples: number[];
      nodes: { id: number; hitCount?: number; callFrame: { functionName: string; url: string } }[];
    };
  }>('Profiler.stop');
  const result = await evaluate<{ samples: { t0: number; t1: number }[]; commits: number }>(
    cdp,
    `(() => {
      window.__typing.active = false;
      return {
        samples: window.__typing.samples.filter((s) => s.t1 > 0).map((s) => ({ t0: s.t0, t1: s.t1 })),
        commits: window.__commits.count,
      };
    })()`,
  );
  const latencies = result.samples.map((s) => s.t1 - s.t0);
  const { samples, nodes, startTime, endTime } = profiled.profile;
  const perSample = samples.length > 0 ? (endTime - startTime) / 1000 / samples.length : 0;
  const byNode = new Map<number, { functionName: string; url: string }>();
  for (const node of nodes) byNode.set(node.id, node.callFrame);
  const hits = new Map<number, number>();
  for (const id of samples) hits.set(id, (hits.get(id) ?? 0) + 1);
  const hot = [...hits.entries()]
    .map(([id, count]) => {
      const frame = byNode.get(id);
      const fn = frame?.functionName || frame?.url?.split('/').pop() || '(anonymous)';
      return { fn, ms: Math.round(count * perSample * 10) / 10 };
    })
    .sort((a, b) => b.ms - a.ms)
    .slice(0, 10);
  return {
    target,
    keys: latencies.length,
    p50: round(percentile(latencies, 50)),
    p95: round(percentile(latencies, 95)),
    max: round(Math.max(...latencies, 0)),
    commitsPerKey: result.samples.length === 0 ? 0 : round(result.commits / result.samples.length),
    hot,
  };
}

interface NavResult {
  from: string;
  to: string;
  /** Click -> the previous screen's root left <main>. */
  exitMs: number;
  /** Click -> new content in <main> and the frame that paints it. */
  paintMs: number;
}

/**
 * Clicks a rail link and times the route change. The page records the click timestamp, then a rAF
 * loop watches for the old <main> root to go and for the content centre to belong to the new screen.
 */
async function navigate(cdp: Cdp, to: string, from: string): Promise<NavResult> {
  const res = await evaluate<{ clickAt: number; exitAt: number; paintAt: number }>(
    cdp,
    `(async () => {
      const link = document.querySelector('a[href="${to}"]');
      if (!link) throw new Error('no nav link for ${to}');
      const main = document.querySelector('main');
      const holder = main.firstElementChild;
      const oldRoot = holder ? holder.firstElementChild : null;
      const clickAt = performance.now();
      link.click();
      let exitAt = null;
      let paintAt = null;
      const point = ${JSON.stringify({ x: Math.round(VIEWPORT.width * 0.62), y: Math.round(VIEWPORT.height * 0.55) })};
      await new Promise((resolve) => {
        const step = () => {
          const now = performance.now();
          if (exitAt === null && oldRoot && !holder.contains(oldRoot)) exitAt = now;
          const current = holder ? holder.firstElementChild : null;
          if (exitAt !== null && current && current !== oldRoot) {
            const hit = document.elementFromPoint(point.x, point.y);
            if (hit && main.contains(hit)) {
              paintAt = now;
              resolve(null);
              return;
            }
          }
          if (now - clickAt > 6000) {
            resolve(null);
            return;
          }
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      });
      return { clickAt, exitAt: exitAt ?? -1, paintAt: paintAt ?? -1 };
    })()`,
  );
  return {
    from,
    to,
    exitMs: res.exitAt < 0 ? -1 : round(res.exitAt - res.clickAt),
    paintMs: res.paintAt < 0 ? -1 : round(res.paintAt - res.clickAt),
  };
}

async function openFinderDock(cdp: Cdp): Promise<void> {
  // The dock folds into a pill; hover opens it. The countries tab carries the 250-row list.
  await evaluate(
    cdp,
    `(() => {
      const pill = document.querySelector('[data-finder-dock]');
      if (pill && pill.tagName === 'BUTTON') pill.click();
    })()`,
  );
  await waitFor(cdp, `document.querySelector('[data-finder-dock][id="finder-dock"]')`, 5000);
  await Bun.sleep(400);
  await evaluate(
    cdp,
    `(() => {
      const tab = document.querySelector('#finder-tab-countries');
      if (tab) tab.click();
    })()`,
  );
  await Bun.sleep(400);
}

async function main(): Promise<void> {
  await mkdir(OUT, { recursive: true });
  const browser = await launchChromium({ ...VIEWPORT, port: 9412, gl });
  const result: Record<string, unknown> = {
    label,
    url,
    gl,
    throttle,
    capturedAt: new Date().toISOString(),
    environment: `${VIEWPORT.width}x${VIEWPORT.height} @1x, ${gl === 'gpu' ? 'ANGLE/OpenGL' : 'SwiftShader (software)'}, headless Chromium, CPU throttle ${throttle}x`,
  };
  try {
    const { cdp } = await openPage(browser.base);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Performance.enable');
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    await cdp.send('Emulation.setDeviceMetricsOverride', { ...VIEWPORT, deviceScaleFactor: 1, mobile: false });
    if (throttle > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle });
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: injectSource });
    // Keep the headless compositor producing frames: without a screencast it stops after a few seconds.
    cdp.on('Page.screencastFrame', (params) => {
      void cdp.send('Page.screencastFrameAck', { sessionId: params.sessionId }).catch(() => undefined);
    });
    await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 20, maxWidth: 480, everyNthFrame: 1 });

    await cdp.send('Page.navigate', { url });
    await waitFor(cdp, `document.querySelector('textarea')`, 30_000);
    await Bun.sleep(1500);

    // --- Idle main thread on the Counselor (the screen the app opens on) -------------
    const counselorIdle = await idleMainThread(cdp);

    // --- Typing: counselor chat -------------------------------------------------------
    const counselor = await typeInto(cdp, 'textarea', 'counselor chat');
    const counselorShot = await screenshot(cdp, `${label}-${gl}-${throttle}x-counselor`);

    // --- Navigation: counselor -> finder ---------------------------------------------
    const nav1 = await navigate(cdp, '/finder', 'counselor');
    await Bun.sleep(2500);
    const finderIdle = await idleMainThread(cdp);
    await openFinderDock(cdp);

    // --- Typing: the country filter (250 rows behind it) -----------------------------
    const countryFilter = await typeInto(
      cdp,
      'input[role="combobox"]',
      'finder country filter',
    );
    const finderShot = await screenshot(cdp, `${label}-${gl}-${throttle}x-finder`);

    // --- Typing: the careers input (no list behind it) --------------------------------
    await evaluate(
      cdp,
      `(() => {
        const tab = document.querySelector('#finder-tab-careers');
        if (tab) tab.click();
      })()`,
    );
    await Bun.sleep(500);
    const careerInput = await typeInto(
      cdp,
      '#finder-panel-careers input',
      'finder careers input',
    );

    // --- Navigation through the four screens -------------------------------------------
    const nav2 = await navigate(cdp, '/my-unis', 'finder');
    await Bun.sleep(1500);
    const myUnisIdle = await idleMainThread(cdp);
    const nav3 = await navigate(cdp, '/settings', 'my-unis');
    await Bun.sleep(1200);
    const settingsIdle = await idleMainThread(cdp);
    const nav4 = await navigate(cdp, '/counselor', 'settings');

    Object.assign(result, {
      idleMainThreadShare: {
        counselor: counselorIdle,
        finder: finderIdle,
        myUnis: myUnisIdle,
        settings: settingsIdle,
      },
      typing: { counselor, countryFilter, careerInput },
      navigation: [nav1, nav2, nav3, nav4],
      screenshots: { counselor: counselorShot, finder: finderShot },
    });
    log(JSON.stringify(result, null, 2));
  } finally {
    try {
      const name = `${OUT}/${label}-${gl}-${throttle}x.json`;
      await writeFile(name, `${JSON.stringify(result, null, 2)}\n`);
    } catch {
      /* the numbers already reached stderr */
    }
    browser.kill();
  }
}

await main();
