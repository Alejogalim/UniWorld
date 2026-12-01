/*
 * Injected before the app loads (Page.addScriptToEvaluateOnNewDocument) for the interaction harness.
 *
 * Three jobs, all measurement-only:
 *  1. Mock the Tauri IPC surface so the UI runs in a plain browser. Unlike inject.js this answers the
 *     SQL queries with one saved profile and a short counselor conversation, so the harness lands on
 *     the Counselor with its chat composer and never has to drive onboarding.
 *  2. A React DevTools hook, present before the bundle evaluates, so the development build reports
 *     every committed root: the commit count and the fibres that actually rendered per keystroke.
 *  3. Keystroke timing: the keydown timestamp and the start of the next animation frame (the frame
 *     in which the typed glyph is painted).
 */
(() => {
  // --- 1. Tauri IPC mock -------------------------------------------------------------
  const PROFILE = {
    name: 'Ada',
    primary_lang: 'en',
    ui_lang: 'en',
    residence_country: 'es',
    program: 'bachelor',
    grades_json: JSON.stringify({ kind: 'alevel', values: { a: '3' } }),
    nationalities_json: JSON.stringify(['es']),
    residence_years: 3,
    diploma_json: null,
    language_tests_json: null,
    intake_year: 2027,
    prior_degree: 0,
    university_years_completed: null,
    budget_json: JSON.stringify({ kind: 'eaa' }),
    counselor_facts_json: JSON.stringify({
      passions: ['astronomy', 'building small satellites'],
      strengths: ['maths', 'writing'],
      goals: ['work in the space industry in Europe'],
      earning: ['enough to live in a city'],
    }),
    weights_json: null,
  };

  // A long conversation, like a student who has been at it for a while: 24 exchanges, so the log is
  // taller than the column and every keystroke in the composer sits on top of a big document.
  const TURNS = [
    [
      'I love astronomy and I am good at maths. I would like to work in the space industry in Europe.',
      'That is a clear starting point: astronomy as the subject you keep coming back to, maths as the tool you trust.\n\nThe European space industry hires through a small set of routes — aerospace engineering, satellite systems, and the ground segment around them. Which of those sounds closer to the work you imagine doing at the end of a normal week?',
    ],
    [
      'The satellite systems side, building things that go into orbit.',
      'Then the degree that keeps the most doors open is aerospace or electrical engineering with a space specialisation: both give you the orbit mechanics and the hardware, and both are hired into by the large integrators as well as the smaller payload companies.\n\nI still need to know two things before I can point at programmes: how far from home you are willing to go, and whether tuition has to be free.',
    ],
  ];
  const MESSAGES = [];
  for (let i = 0; i < 24; i += 1) {
    const turn = TURNS[i % 2];
    MESSAGES.push({ role: 'user', content: turn[0] });
    MESSAGES.push({ role: 'assistant', content: turn[1] });
  }

  const sqlSelect = (args) => {
    const query = String(args && args.query ? args.query : '');
    if (query.includes('FROM profile WHERE id = 1')) return [PROFILE];
    if (query.includes('FROM profile_language')) {
      return [
        { lang_code: 'en', level: 'native' },
        { lang_code: 'es', level: 'native' },
      ];
    }
    if (query.includes('last_insert_rowid')) return [{ id: 1 }];
    if (query.includes("FROM counselor_session WHERE status = 'active'")) return [{ id: 1 }];
    if (query.includes('FROM counselor_session WHERE id =')) {
      return [{ id: 1, provider: 'openrouter', weights_json: null }];
    }
    if (query.includes('FROM counselor_message')) return MESSAGES;
    return [];
  };

  let callbackId = 0;
  const invoke = async (cmd, args) => {
    if (cmd === 'plugin:sql|load') return args.db;
    if (cmd === 'plugin:sql|select') return sqlSelect(args);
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

  // --- 2. React DevTools hook: one record per committed root --------------------------
  const commits = (window.__commits = { count: 0, lastAt: 0 });

  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true,
    renderers: new Map(),
    inject: () => 1,
    onCommitFiberRoot: () => {
      commits.count += 1;
      commits.lastAt = performance.now();
    },
    onCommitFiberUnmount: () => undefined,
    onPostCommitFiberRoot: () => undefined,
    checkDCE: () => undefined,
    setStrictMode: () => undefined,
    getFiberRoots: () => new Set(),
  };

  /*
   * Headless Chromium only produces a frame when something invalidates the page, so a still screen
   * stops calling requestAnimationFrame and a key that lands in that lull looks slow. One 1px
   * element with an opacity animation keeps the compositor ticking, so the rAF clock used below is
   * the frame clock and not the compositor's idleness.
   */
  document.addEventListener('DOMContentLoaded', () => {
    const clock = document.createElement('div');
    clock.setAttribute('aria-hidden', 'true');
    clock.style.cssText =
      'position:fixed;left:0;top:0;width:1px;height:1px;pointer-events:none;z-index:2147483647;' +
      'background:#000;will-change:opacity;animation:harness-frame-clock 1s linear infinite;';
    const style = document.createElement('style');
    style.textContent = '@keyframes harness-frame-clock{from{opacity:0.99}to{opacity:1}}';
    document.head.append(style);
    document.body.append(clock);
  });

  // --- 3. Keystroke timing ------------------------------------------------------------
  const typing = (window.__typing = { samples: [], active: false });
  document.addEventListener(
    'keydown',
    (event) => {
      if (!typing.active || event.key.length !== 1) return;
      const sample = { key: event.key, t0: performance.now(), t1: 0, commits: commits.count, rendered: commits.rendered };
      requestAnimationFrame(() => {
        sample.t1 = performance.now();
        typing.samples.push(sample);
      });
    },
    true,
  );
})();
