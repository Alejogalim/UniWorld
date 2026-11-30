/*
 * Injected before the app loads (Page.addScriptToEvaluateOnNewDocument).
 *
 * Two jobs, both measurement-only:
 *  1. Mock the Tauri IPC surface so the UI runs in a plain browser: the SQL plugin answers
 *     empty results (no profile -> onboarding -> the harness clicks Finder), keychain calls
 *     answer null. Nothing here touches the app's own code.
 *  2. Count what the page actually renders: one WebGL clear per globe frame, the
 *     requestAnimationFrame cadence, and the cost of a frame that issued draws, measured as
 *     rAF callback start -> gl.finish() so GPU work is included.
 */
(() => {
  // --- 1. Tauri IPC mock -------------------------------------------------------------
  let callbackId = 0;
  const invoke = async (cmd, args) => {
    if (cmd === 'plugin:sql|load') return args.db;
    if (cmd === 'plugin:sql|select') return [];
    if (cmd === 'plugin:sql|execute') return [0, null];
    if (cmd === 'plugin:sql|close') return true;
    if (cmd === 'secret_get') return null;
    return null;
  };
  window.__TAURI_INTERNALS__ = {
    invoke,
    transformCallback: (cb) => {
      const id = ++callbackId;
      window[`_${id}`] = cb;
      return id;
    },
    unregisterCallback: (id) => {
      delete window[`_${id}`];
    },
    convertFileSrc: (p) => p,
    metadata: { currentWindow: { label: 'main' }, currentWebview: { windowLabel: 'main', label: 'main' } },
  };

  // --- 2. Rendering counters ---------------------------------------------------------
  const MAX = 4000;
  const perf = (window.__perf = {
    clearTimes: [],
    rafTimes: [],
    costs: [],
    frameDraws: [],
    draws: 0,
    firstClear: null,
    gl: null,
    marks: {},
    mark(name) {
      perf.marks[name] = performance.now();
    },
  });

  const push = (arr, value, max = MAX) => {
    arr.push(value);
    if (arr.length > max) arr.shift();
  };

  const originalGetContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
    const ctx = originalGetContext.call(this, type, ...rest);
    if (ctx && (type === 'webgl' || type === 'webgl2') && !perf.gl) perf.gl = ctx;
    return ctx;
  };

  for (const proto of [window.WebGLRenderingContext && WebGLRenderingContext.prototype, window.WebGL2RenderingContext && WebGL2RenderingContext.prototype]) {
    if (!proto || !proto.clear) continue;
    const original = proto.clear;
    proto.clear = function (...args) {
      const t = performance.now();
      push(perf.clearTimes, t);
      if (perf.firstClear === null) perf.firstClear = t;
      return original.apply(this, args);
    };
    for (const name of ['drawElements', 'drawArrays']) {
      const draw = proto[name];
      if (!draw) continue;
      proto[name] = function (...args) {
        perf.draws += 1;
        return draw.apply(this, args);
      };
    }
  }

  // Cost of a frame that drew: callback start -> GPU finished with its commands.
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (callback) =>
    raf((t) => {
      const gl = perf.gl;
      const draws = perf.draws;
      const start = performance.now();
      callback(t);
      if (gl && perf.draws > draws) {
        gl.finish();
        const elapsed = performance.now() - start;
        push(perf.costs, [start, elapsed]);
        push(perf.frameDraws, perf.draws - draws);
      }
    });

  let lastRaf = null;
  const sample = (t) => {
    if (lastRaf !== null) push(perf.rafTimes, [t, t - lastRaf]);
    lastRaf = t;
    raf(sample);
  };
  raf(sample);
})();
