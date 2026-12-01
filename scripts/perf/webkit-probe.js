/*
 * Real-engine interaction probe: loads the built app in WebKitGTK (the engine Tauri uses on Linux)
 * through a GTK WebView, drives the same interactions the headless-Chromium harness drives, and
 * writes the numbers and screenshots. Run it with the user's software-rendering setting:
 *
 *   WEBKIT_DISABLE_DMABUF_RENDERER=1 gjs scripts/perf/webkit-probe.js \
 *     --url=http://localhost:4173/ --out=.plans/perf/before-webkit.json --png-prefix=before-webkit
 *
 * Typing is synthesised the way the engine delivers it to React: the element's native value setter
 * plus an `input` event (what a real keystroke produces after the OS layer). The clock is
 * requestAnimationFrame: the frame that paints the glyph. The probe's injected frame clock keeps
 * WebKit producing frames while a screen is otherwise still.
 */
imports.gi.versions.Gtk = '3.0';
imports.gi.versions.WebKit2 = '4.1';

const { Gtk, WebKit2, GLib } = imports.gi;

const CLI = typeof ARGV !== 'undefined' ? ARGV : [];
function arg(name, fallback) {
  const inline = CLI.find((a) => a.startsWith(`--${name}=`));
  if (inline) return inline.slice(name.length + 3);
  const index = CLI.indexOf(`--${name}`);
  return index >= 0 ? CLI[index + 1] : fallback;
}

const URL_APP = arg('url', 'http://localhost:4173/');
const OUT = arg('out', '.plans/perf/webkit.json');
const PNG_PREFIX = arg('png-prefix', 'webkit');
const WIDTH = Number(arg('width', '1440'));
const HEIGHT = Number(arg('height', '900'));

const injectSource = new TextDecoder('utf-8').decode(
  imports.gi.GLib.file_get_contents('scripts/perf/interaction-inject.js')[1],
);

const PAGE_PRELUDE = `
  const raf = () => new Promise((r) => requestAnimationFrame(r));
  const q = (values, p) => {
    if (!values.length) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
  };
  const r1 = (n) => Math.round(n * 10) / 10;
  const frameStats = (deltas) => ({
    n: deltas.length,
    p50: r1(q(deltas, 50)),
    p95: r1(q(deltas, 95)),
    max: r1(Math.max(...deltas, 0)),
  });
  const idle = async (ms) => {
    const deltas = [];
    let prev = performance.now();
    const start = prev;
    await new Promise((resolve) => {
      const tick = (t) => {
        deltas.push(t - prev);
        prev = t;
        if (performance.now() - start >= ms) resolve();
        else requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    return frameStats(deltas);
  };
  /*
   * key -> pixel: the input event timestamp, the animation frame that lays the glyph out, and the
   * moment the main thread is free again after that frame (a setTimeout(0) scheduled inside the rAF
   * callback runs after style, layout and the software paint). settle is the number the student
   * feels; frame is the frame start.
   */
  const typeInto = async (selector, keys) => {
    const el = document.querySelector(selector);
    if (!el) throw new Error('missing ' + selector);
    el.focus();
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    setter.call(el, '');
    el.dispatchEvent(new Event('input', { bubbles: true }));
    await raf();
    await new Promise((r) => setTimeout(r, 250));
    const frameLatencies = [];
    const settleLatencies = [];
    const frameDeltas = [];
    let lastFrame = 0;
    // Sustained cadence while the keys keep coming: the compositor's honest number.
    const typingFrames = [];
    let recording = true;
    let lastRecorded = 0;
    const record = (t) => {
      if (!recording) return;
      if (lastRecorded) typingFrames.push(t - lastRecorded);
      lastRecorded = t;
      requestAnimationFrame(record);
    };
    requestAnimationFrame(record);
    for (let i = 0; i < keys; i += 1) {
      const value = el.value + 'abcdefghijklmnopqrstuvwxyz'[i % 26];
      const t0 = performance.now();
      setter.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      const sample = await new Promise((resolve) => {
        requestAnimationFrame((t) => {
          if (lastFrame) frameDeltas.push(t - lastFrame);
          lastFrame = t;
          const frameLatency = t - t0;
          setTimeout(() => resolve({ frameLatency, settleLatency: performance.now() - t0 }), 0);
        });
      });
      frameLatencies.push(sample.frameLatency);
      settleLatencies.push(sample.settleLatency);
      await new Promise((r) => setTimeout(r, 40));
    }
    recording = false;
    return {
      keys: frameLatencies.length,
      frame: {
        p50: r1(q(frameLatencies, 50)),
        p95: r1(q(frameLatencies, 95)),
        max: r1(Math.max(...frameLatencies, 0)),
      },
      settle: {
        p50: r1(q(settleLatencies, 50)),
        p95: r1(q(settleLatencies, 95)),
        max: r1(Math.max(...settleLatencies, 0)),
      },
      frameDeltas: frameStats(frameDeltas),
      typingFrames: frameStats(typingFrames),
    };
  };
  /*
   * Navigation: click -> the first painted frame after the old screen has left the document.
   * The screen is either <main>'s first child (a router outlet) or the child of a stable wrapper
   * inside it, so both shapes are handled: the old screen is gone when that element (or the one
   * under it) is detached. A setTimeout(0) inside the rAF callback marks the end of that frame's
   * paint on the main thread.
   */
  const navigate = async (href) => {
    const link = document.querySelector('a[href="' + href + '"]');
    if (!link) throw new Error('no nav link ' + href);
    const main = document.querySelector('main');
    const first = main.firstElementChild;
    const second = first ? first.firstElementChild : null;
    const gone = () => !first || !first.isConnected || (second !== null && !second.isConnected);
    const t0 = performance.now();
    link.click();
    // Everything React does for the route change (commit, DOM insert) is inside this click task.
    const clickTaskMs = r1(performance.now() - t0);
    let goneAt = null;
    let paintAt = null;
    let worst = 0;
    let last = t0;
    let frames = 0;
    await new Promise((resolve) => {
      const step = (t) => {
        frames += 1;
        worst = Math.max(worst, t - last);
        last = t;
        if (gone()) {
          if (goneAt === null) goneAt = t;
          setTimeout(() => {
            paintAt = performance.now();
            resolve();
          }, 0);
          return;
        }
        if (t - t0 > 9000) {
          resolve();
          return;
        }
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
    return {
      clickTaskMs,
      goneMs: goneAt === null ? -1 : r1(goneAt - t0),
      paintMs: paintAt === null ? -1 : r1(paintAt - t0),
      frames,
      worstFrameMs: r1(worst),
    };
  };

`;

function pageScript(body) {
  return `window.__probe = null; (async () => { try { ${PAGE_PRELUDE} const value = await (async () => { ${body} })(); window.__probe = JSON.stringify({ ok: true, value }); } catch (error) { window.__probe = JSON.stringify({ ok: false, error: String(error && error.stack || error) }); } })(); 0;`;
}

let win;
let view;
let phaseIndex = 0;
const result = { url: URL_APP, capturedAt: new Date().toISOString() };

function runJS(js, callback) {
  view.evaluate_javascript(js, -1, null, null, null, (webView, res) => {
    try {
      const value = webView.evaluate_javascript_finish(res);
      callback(null, value ? value.to_string() : null);
    } catch (error) {
      callback(error);
    }
  });
}

/** Runs a phase body, waits for its `window.__probe`, stores it under `key`, then continues. */
function phase(key, body, next) {
  runJS(pageScript(body), (err) => {
    if (err) {
      result[key] = { error: String(err) };
      next();
      return;
    }
    const deadline = Date.now() + 15_000;
    const poll = () => {
      runJS('window.__probe', (pollErr, text) => {
        if (!pollErr && text && text !== 'null') {
          try {
            const parsed = JSON.parse(text);
            result[key] = parsed.ok ? parsed.value : { error: parsed.error };
          } catch (parseErr) {
            result[key] = { error: `bad probe: ${parseErr}` };
          }
          next();
          return;
        }
        if (Date.now() > deadline) {
          result[key] = { error: 'timeout waiting for the phase' };
          next();
          return;
        }
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 120, () => {
          poll();
          return GLib.SOURCE_REMOVE;
        });
      });
    };
    poll();
  });
}

function snapshot(name, next) {
  view.get_snapshot(WebKit2.SnapshotRegion.VISIBLE, WebKit2.SnapshotOptions.NONE, null, (webView, res) => {
    try {
      const surface = webView.get_snapshot_finish(res);
      const width = surface.getWidth ? surface.getWidth() : WIDTH;
      const height = surface.getHeight ? surface.getHeight() : HEIGHT;
      const pixbuf = imports.gi.Gdk.pixbuf_get_from_surface(surface, 0, 0, width, height);
      pixbuf.savev(`${PNG_PREFIX}-${name}.png`, 'png', [], []);
    } catch (error) {
      result[`snapshot:${name}`] = String(error);
    }
    next();
  });
}

Gtk.init(null);
win = new Gtk.Window({ default_width: WIDTH, default_height: HEIGHT, title: 'UniWorld perf probe' });
view = new WebKit2.WebView();
const manager = view.get_user_content_manager();
manager.add_script(
  WebKit2.UserScript.new(
    injectSource,
    WebKit2.UserContentInjectedFrames.TOP_FRAME,
    WebKit2.UserScriptInjectionTime.START,
    null,
    null,
  ),
);
win.add(view);
win.set_keep_above(true);
// Floating, so the tiling compositor does not resize it: every measured frame must cover the same area.
win.set_type_hint(imports.gi.Gdk.WindowTypeHint.DIALOG);
win.show_all();
win.present();
// The compositor may tile the window while it maps, so the size is re-applied once it is up; the
// probe reports the size it actually measured (env.width / env.height) with every run.
GLib.timeout_add(GLib.PRIORITY_DEFAULT, 400, () => {
  // --fullscreen pins the geometry to the whole output: the look screenshots must have the same size.
  if (CLI.includes('--fullscreen')) win.fullscreen();
  else win.move_resize(40, 40, WIDTH, HEIGHT);
  return GLib.SOURCE_REMOVE;
});
view.load_uri(URL_APP);

// Wait for the app to reach the Counselor composer (profile + conversation from the IPC mock).
// A load that never paints is retried once with a fresh navigation: the software renderer on a cold
// start occasionally takes longer than the first window allows.
function waitReady(next, retried = false) {
  const deadline = Date.now() + 20_000;
  const poll = () =>
    runJS(
      `(() => { const el = document.querySelector('textarea'); return el ? 'ready' : 'waiting'; })()`,
      (err, text) => {
        if (text === 'ready') {
          GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1200, () => {
            next();
            return GLib.SOURCE_REMOVE;
          });
          return;
        }
        if (Date.now() > deadline) {
          if (!retried) {
            view.reload();
            waitReady(next, true);
            return;
          }
          result.error = 'app never reached the counselor composer';
          next();
          return;
        }
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 200, () => {
          poll();
          return GLib.SOURCE_REMOVE;
        });
      },
    );
  poll();
}

const quick = CLI.includes('--quick');

/**
 * Keeps the measured window at the app's own default size. The tiling compositor sometimes maps the
 * window to the whole output instead; a small window is also the reliable one (a large software-rendered
 * first paint can outlast the readiness wait). Four attempts, then the run records whatever it got.
 */
function fitWindow(next, attempt = 0) {
  runJS('window.innerWidth', (err, text) => {
    const width = Number(text);
    if (Number.isFinite(width) && width > 0 && width <= 1100) {
      next();
      return;
    }
    if (attempt >= 4) {
      next();
      return;
    }
    win.resize(1000, 760);
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 350, () => {
      fitWindow(next, attempt + 1);
      return GLib.SOURCE_REMOVE;
    });
  });
}

const steps = [
  () => waitReady(() => fitWindow(run)),
  () =>
    phase(
      'env',
      `return {
        dpr: window.devicePixelRatio,
        width: window.innerWidth,
        height: window.innerHeight,
        visibility: document.visibilityState,
        hidden: document.hidden,
        coarsePointer: matchMedia('(pointer: coarse)').matches,
        reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
        dark: document.documentElement.classList.contains('dark'),
        canvas: (() => {
          const c = document.querySelector('.star-field');
          if (!c) return null;
          const r = c.getBoundingClientRect();
          return { backingW: c.width, backingH: c.height, cssW: c.clientWidth, cssH: c.clientHeight, rectW: Math.round(r.width), rectH: Math.round(r.height) };
        })(),
      };`,
      run,
    ),
  ...(quick ? [] : [() => phase('counselorIdle', `return await idle(3000);`, run)]),
  () => phase('counselorTyping', `return await typeInto('textarea', 20);`, run),
  () => snapshot('counselor', run),
  () => phase('navFinder', `return await navigate('/finder');`, run),
  ...(quick ? [] : [() => phase('finderIdle', `await new Promise((r) => setTimeout(r, 2500)); return await idle(2500);`, run)]),
  // One phase opens the dock, holds it open with the pointer event a real pointer would send, and
  // switches to the countries tab: three round-trips used to let the auto-collapse close it.
  () =>
    phase(
      'dockOpen',
      `const pill = document.querySelector('[data-finder-dock]');
       if (pill && pill.tagName === 'BUTTON') pill.click();
       for (let i = 0; i < 40; i += 1) {
         if (document.querySelector('[data-finder-dock][id="finder-dock"]')) break;
         await new Promise((r) => setTimeout(r, 100));
       }
       const panel = document.querySelector('[data-finder-dock][id="finder-dock"]');
       if (!panel) return 'missing';
       panel.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));
       await new Promise((r) => setTimeout(r, 350));
       const tab = document.querySelector('#finder-tab-countries');
       if (tab) tab.click();
       await new Promise((r) => setTimeout(r, 450));
       return document.querySelector('input[role="combobox"]') ? 'open' : 'no-input';`,
      run,
    ),
  () =>
    phase(
      'countryTyping',
      `const input = document.querySelector('input[role="combobox"]');
       if (!input) return { error: 'dock closed before typing' };
       return await typeInto('input[role="combobox"]', 20);`,
      run,
    ),
  // Clear the filter first: the screenshot should show the dock's look, not an empty result list.
  () =>
    phase(
      'clearFilter',
      `const input = document.querySelector('input[role="combobox"]');
       if (!input) return 'missing';
       const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
       setter.call(input, '');
       input.dispatchEvent(new Event('input', { bubbles: true }));
       await new Promise((r) => setTimeout(r, 400));
       return 'cleared';`,
      run,
    ),
  () => snapshot('finder', run),
  () => phase('navMyUnis', `return await navigate('/my-unis');`, run),
  ...(quick ? [] : [() => phase('myUnisIdle', `await new Promise((r) => setTimeout(r, 1500)); return await idle(2500);`, run)]),
  () => phase('navSettings', `return await navigate('/settings');`, run),
  ...(quick ? [] : [() => phase('settingsIdle', `await new Promise((r) => setTimeout(r, 1500)); return await idle(2500);`, run)]),
  () => phase('navCounselor', `return await navigate('/counselor');`, run),
  // Second pass: every chunk and screen is warm, which is the loop the student actually lives in.
  ...(quick
    ? []
    : [
        () => phase('navFinderWarm', `await new Promise((r) => setTimeout(r, 600)); return await navigate('/finder');`, run),
        () => phase('navMyUnisWarm', `await new Promise((r) => setTimeout(r, 600)); return await navigate('/my-unis');`, run),
        () => phase('navSettingsWarm', `await new Promise((r) => setTimeout(r, 600)); return await navigate('/settings');`, run),
        () => phase('navCounselorWarm', `await new Promise((r) => setTimeout(r, 600)); return await navigate('/counselor');`, run),
      ]),
];

function run() {
  if (phaseIndex >= steps.length) {
    const text = JSON.stringify(result, null, 2);
    imports.gi.GLib.file_set_contents(OUT, text);
    print(text);
    imports.system.exit(0);
    return;
  }
  const step = steps[phaseIndex];
  phaseIndex += 1;
  step();
}

GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
  run();
  return GLib.SOURCE_REMOVE;
});

Gtk.main();
