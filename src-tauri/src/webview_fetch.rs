//! Hidden-webview fetching.
//!
//! Bachelorsportal (BP) and the DAAD search are behind a Cloudflare/WAF gate that answers plain
//! HTTP with 403. A real webview engine passes it, so this module owns one hidden `WebviewWindow`
//! that navigates to such pages, waits for the document to be ready (including waiting out a
//! Cloudflare interstitial), runs an extraction script in the page's main world and returns the
//! script's JSON value.
//!
//! Data comes back through `Webview::eval_with_callback` (wry: webkit2gtk `run_javascript` on
//! Linux, WebView2 `ExecuteScriptWithResult` on Windows). That is deliberate: the remote page gets
//! **no IPC surface at all** — no `remote.urls` capability, no command it could invoke. The page
//! can only be read by scripts we inject from Rust.
//!
//! Contract for `script`: a JavaScript *expression* that evaluates to a (possibly async) function.
//! It is called with no arguments, in the page's main world, once the document is ready, and its
//! resolved value is serialised to JSON. It may click things, await timers and fetch, but it must
//! not depend on anything injected elsewhere.
//!
//! Requests are serialised (one hidden window) and rate limited to one navigation per host per 2 s.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tauri::{AppHandle, State, Url, Webview, WebviewUrl, WebviewWindow, WebviewWindowBuilder, Wry};
use tokio::sync::{oneshot, Mutex as AsyncMutex};

/// Label of the single, reusable hidden window.
pub const WINDOW_LABEL: &str = "webfetch";

/// Minimum gap between two requests to the same host.
pub const HOST_MIN_GAP: Duration = Duration::from_millis(2_000);
/// How long a page may spend loading / behind a challenge before the script gives up.
const DEFAULT_READY_TIMEOUT_MS: u64 = 30_000;
/// Hard ceiling for a spike run, including navigation and extraction. Debug builds only.
#[cfg(debug_assertions)]
const DEFAULT_HARD_TIMEOUT_S: u64 = 60;

/// Dev knobs so a spike run can be shortened without recompiling. Debug builds only.
#[cfg(debug_assertions)]
fn env_u64(key: &str, fallback: u64) -> u64 {
    std::env::var(key).ok().and_then(|v| v.parse().ok()).unwrap_or(fallback)
}

#[cfg(debug_assertions)]
fn hard_timeout() -> Duration {
    Duration::from_secs(env_u64("UNIWORLD_SPIKE_HARD_S", DEFAULT_HARD_TIMEOUT_S))
}
/// Poll interval while waiting for the page.
const POLL: Duration = Duration::from_millis(400);
/// Bound on cancels that arrive before their request is registered; see `HiddenBrowser::cancel`.
const MAX_EARLY_CANCELS: usize = 256;
/// A single `eval_with_callback` that does not answer within this window is considered lost
/// (the document was replaced by a navigation while the script was in flight).
const EVAL_TIMEOUT: Duration = Duration::from_secs(3);

/// Script injected at document start in the hidden window. It records every `fetch` and XHR the
/// page makes so we can tell whether BP's filters talk to a JSON endpoint we could call directly.
const NET_HOOK: &str = r#"
(function () {
  if (window.__uniworld_net) return;
  var log = [];
  window.__uniworld_net = log;
  var CAP = 200;
  function push(e) { if (log.length < CAP) log.push(e); }
  function now() { try { return Math.round(performance.now()); } catch (e) { return 0; } }
  function head(t) { return typeof t === "string" ? t.slice(0, 20000) : null; }
  function bodyStr(b) {
    try {
      if (typeof b === "string") return b.slice(0, 4000);
      if (b && typeof b === "object" && typeof b.toString === "function") return String(b).slice(0, 200);
    } catch (e) {}
    return null;
  }
  function hdrStr(h) {
    try {
      if (!h) return null;
      if (typeof h === "object" && typeof h.entries === "function") return JSON.stringify(Object.fromEntries(h.entries())).slice(0, 600);
      return JSON.stringify(h).slice(0, 600);
    } catch (e) { return null; }
  }
  try {
    var origFetch = window.fetch;
    if (origFetch) {
      window.fetch = function (input, init) {
        var url = "";
        try { url = typeof input === "string" ? input : (input && input.url) || String(input); } catch (e) {}
        var rec = {
          kind: "fetch", url: url, method: (init && init.method) || (input && input.method) || "GET",
          at: now(), status: null, ct: null, head: null, error: null,
          body: bodyStr(init && init.body), reqHeaders: hdrStr(init && init.headers)
        };
        push(rec);
        var p = origFetch.apply(this, arguments);
        try {
          p.then(function (res) {
            try {
              rec.status = res.status;
              rec.ct = res.headers.get("content-type") || "";
              var clone = res.clone();
              clone.text().then(function (t) { rec.head = head(t); }, function () {});
            } catch (e) {}
          }, function (err) { rec.error = String(err); });
        } catch (e) {}
        return p;
      };
    }
  } catch (e) {}
  try {
    window.__uniworld_nav = [];
    var __push = history.pushState, __rep = history.replaceState;
    history.pushState = function () { try { window.__uniworld_nav.push({ kind: "pushState", url: String(arguments[2] || "") }); } catch (e) {} return __push.apply(this, arguments); };
    history.replaceState = function () { try { window.__uniworld_nav.push({ kind: "replaceState", url: String(arguments[2] || "") }); } catch (e) {} return __rep.apply(this, arguments); };
  } catch (e) {}
  try {
    window.__uniworld_errors = [];
    window.addEventListener("error", function (e) {
      try {
        if (window.__uniworld_errors.length < 50) window.__uniworld_errors.push({ kind: "error", message: String(e.message), src: String(e.filename || "").slice(0, 200), line: e.lineno, col: e.colno });
      } catch (x) {}
    }, true);
    window.addEventListener("unhandledrejection", function (e) {
      try {
        if (window.__uniworld_errors.length < 50) window.__uniworld_errors.push({ kind: "rejection", message: String((e.reason && (e.reason.stack || e.reason.message)) || e.reason).slice(0, 500) });
      } catch (x) {}
    });
  } catch (e) {}
  try {
    var XO = XMLHttpRequest.prototype.open;
    var XS = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (method, url) {
      this.__uniworld_rec = { kind: "xhr", method: method, url: String(url), at: now(),
                              status: null, ct: null, head: null, error: null, body: null, reqHeaders: null };
      push(this.__uniworld_rec);
      return XO.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function () {
      var rec = this.__uniworld_rec;
      var xhr = this;
      if (rec) rec.body = bodyStr(arguments[0]);
      if (rec) {
        this.addEventListener("loadend", function () {
          rec.status = xhr.status;
          try { rec.ct = xhr.getResponseHeader("content-type") || ""; } catch (e) {}
          try { rec.head = head(xhr.responseText); } catch (e) { rec.head = "<unreadable>"; }
        });
      }
      return XS.apply(this, arguments);
    };
  } catch (e) {}
})();
"#;

/// Waits for a ready document, then runs the extraction script. Idempotent per request id.
const BOOT_TEMPLATE: &str = r##"
(function () {
  try {
    window.__uniworld_boot_seen = (window.__uniworld_boot_seen || 0) + 1;
  } catch (e) {}
  try {
    var ID = __ID__, READY_MS = __READY_MS__, EXPECTED = __EXPECTED__;
    var EXTRACT = (__EXTRACT__);
    // Only extract from the document we asked for: a fresh window starts on about:blank and a
    // reused window still shows the previous page until the navigation commits.
    function matchExpected() {
      try {
        if (!EXPECTED) return true;
        if (location.protocol === "about:") return false;
        var a = new URL(location.href), b = new URL(EXPECTED);
        if (a.origin !== b.origin) return false;
        var pa = a.pathname.replace(/\/+$/, ""), pb = b.pathname.replace(/\/+$/, "");
        if (pa !== pb) return false;
        if (b.search) {
          var bp = new URLSearchParams(b.search), ap = new URLSearchParams(a.search);
          var ok = true;
          bp.forEach(function (v, k) { if (ap.get(k) !== v) ok = false; });
          if (!ok) return false;
        }
        return true;
      } catch (e) { return true; }
    }
    function isChallenge() {
      try {
        var t = (document.title || "").toLowerCase();
        if (/just a moment|attention required|checking your browser|verifying you are human|verify you are human|ddos-guard|access denied/.test(t)) return true;
        if (document.querySelector("#challenge-form, #cf-challenge-running, #challenge-stage, .cf-browser-verification")) return true;
        var b = document.body ? (document.body.innerText || "").slice(0, 300) : "";
        if (/checking your browser|verify you are human|enable javascript and cookies/i.test(b)) return true;
        return false;
      } catch (e) { return false; }
    }
    var S = window.__uniworld_task;
    if (S && S.id === ID) return;
    if (!window.__uniworld_first_at) window.__uniworld_first_at = Date.now();
    S = window.__uniworld_task = {
      id: ID, done: false, ok: false, phase: "starting", error: null, value: null,
      readyMs: null, elapsedMs: null, finalHref: location.href, title: document.title, page: null
    };
    function finish(ok, value, error) {
      S.ok = ok; S.value = value; S.error = error; S.done = true;
      S.elapsedMs = Date.now() - window.__uniworld_first_at;
      S.finalHref = location.href; S.title = document.title;
      S.page = { readyState: document.readyState, title: document.title, href: location.href,
                 hasTauriInternals: typeof window.__TAURI_INTERNALS__ !== "undefined" };
    }
    function go() {
      if (S.done) return;
      S.finalHref = location.href; S.title = document.title;
      var wrongDoc = !matchExpected();
      if (document.readyState !== "complete" || isChallenge() || wrongDoc) {
        S.phase = isChallenge() ? "challenge" : (wrongDoc ? ("wrong-document:" + location.href.slice(0, 80)) : ("loading:" + document.readyState));
        if (Date.now() - window.__uniworld_first_at > READY_MS) {
          finish(false, null, "timeout after " + READY_MS + "ms in phase " + S.phase + " at " + location.href);
          return;
        }
        setTimeout(go, 250);
        return;
      }
      S.phase = "extracting";
      try { S.readyMs = Math.round(performance.now()); } catch (e) { S.readyMs = null; }
      Promise.resolve().then(function () { return EXTRACT(ID); })
        .then(function (v) { finish(true, v, null); })
        .catch(function (e) { finish(false, null, "extract failed: " + String((e && e.stack) || e)); });
    }
    go();
  } catch (e) {
    window.__uniworld_boot_error = String((e && e.stack) || e);
  }
})();
"##;

const PROBE_JS: &str = r#"
(function () {
  var s = window.__uniworld_task;
  var out = {
    bootSeen: window.__uniworld_boot_seen || 0,
    bootError: window.__uniworld_boot_error || null,
    docTitle: document.title,
    readyState: document.readyState,
    href: location.href
  };
  if (s) {
    out.id = s.id; out.done = s.done; out.ok = s.ok; out.phase = s.phase; out.error = s.error;
    out.readyMs = s.readyMs; out.elapsedMs = s.elapsedMs; out.title = s.title;
    out.href = s.finalHref; out.page = s.page;
  }
  return out;
})()
"#;

const VALUE_JS: &str = r#"
(function () {
  var s = window.__uniworld_task;
  if (!s) return "null";
  return JSON.stringify({ value: s.value });
})()
"#;

/// Dev knob: create the fetch window mapped (but far offscreen) so the page gets a real layout
/// and IntersectionObserver fires. `UNIWORLD_SPIKE_VISIBLE=1`.
#[cfg(debug_assertions)]
fn want_visible() -> bool {
    std::env::var("UNIWORLD_SPIKE_VISIBLE").map(|v| v == "1").unwrap_or(false)
}

/// Poll logging exists only in debug builds; a release binary never reads this env var.
fn verbose() -> bool {
    cfg!(debug_assertions)
        && std::env::var("UNIWORLD_SPIKE_VERBOSE").map(|v| v == "1").unwrap_or(false)
}

fn boot_js(id: u64, extract: &str, ready_ms: u64, expected_url: &str) -> String {
    BOOT_TEMPLATE
        .replace("__ID__", &id.to_string())
        .replace("__READY_MS__", &ready_ms.to_string())
        .replace("__EXPECTED__", &serde_json::to_string(expected_url).unwrap_or_else(|_| "null".into()))
        .replace("__EXTRACT__", extract)
}

#[derive(Debug, Clone, Default, serde::Serialize)]
pub struct FetchOutcome {
    pub url: String,
    pub final_url: Option<String>,
    pub title: Option<String>,
    /// Milliseconds from navigation start (page `performance.now()`) to a ready document.
    pub ready_ms: Option<u64>,
    /// Milliseconds spent inside `fetch` (navigation + waiting + extraction + rate limit).
    pub total_ms: u64,
    pub timed_out: bool,
    pub cancelled: bool,
    pub error: Option<String>,
    pub value: Option<serde_json::Value>,
    pub page: Option<serde_json::Value>,
    pub window_created: bool,
    pub window_visible: bool,
    pub navigated: bool,
    pub nav_attempts: u32,
}

#[derive(Debug, serde::Deserialize)]
struct Probe {
    id: Option<u64>,
    done: Option<bool>,
    ok: Option<bool>,
    phase: Option<String>,
    error: Option<String>,
    #[serde(rename = "readyMs")]
    ready_ms: Option<u64>,
    title: Option<String>,
    href: Option<String>,
    page: Option<serde_json::Value>,
    #[serde(rename = "bootSeen", default)]
    boot_seen: u32,
    #[serde(rename = "bootError", default)]
    boot_error: Option<String>,
    #[serde(rename = "docTitle", default)]
    doc_title: String,
    #[serde(rename = "readyState", default)]
    ready_state: String,
}

/// One hidden window, requests serialised, per-host pacing.
pub struct HiddenBrowser {
    window: AsyncMutex<Option<WebviewWindow<Wry>>>,
    last_hit: Mutex<HashMap<String, Instant>>,
    cancels: Mutex<HashMap<String, Arc<AtomicBool>>>,
    /// Cancels that arrived while their `invoke` was still in flight; consumed by `begin`.
    early_cancels: Mutex<HashSet<String>>,
    next_id: AtomicU64,
}

impl Default for HiddenBrowser {
    fn default() -> Self {
        Self {
            window: AsyncMutex::new(None),
            last_hit: Mutex::new(HashMap::new()),
            cancels: Mutex::new(HashMap::new()),
            early_cancels: Mutex::new(HashSet::new()),
            // Seed from the pid so request ids (and the sessionStorage markers that survive a
            // navigation inside the page) never collide with a previous process run.
            next_id: AtomicU64::new(std::process::id() as u64 * 1_000_000),
        }
    }
}

impl HiddenBrowser {
    /// Registers the cancellation flag for `request_id` before the request starts, so a cancel
    /// that arrives while the request is queued for the shared window still works.
    pub fn begin(&self, request_id: &str) -> Arc<AtomicBool> {
        // A cancel that beat the IPC message here starts the request already cancelled.
        let cancelled_early = match self.early_cancels.lock() {
            Ok(mut early) => early.remove(request_id),
            Err(_) => false,
        };
        let flag = Arc::new(AtomicBool::new(cancelled_early));
        if let Ok(mut cancels) = self.cancels.lock() {
            cancels.insert(request_id.to_string(), flag.clone());
        }
        flag
    }

    pub fn cancel(&self, request_id: &str) -> bool {
        let flagged = match self.cancels.lock() {
            Ok(cancels) => match cancels.get(request_id) {
                Some(flag) => {
                    flag.store(true, Ordering::Relaxed);
                    true
                }
                None => false,
            },
            Err(_) => false,
        };
        if flagged {
            return true;
        }
        // Nothing registered yet: remember it so the request stops the moment it starts.
        match self.early_cancels.lock() {
            Ok(mut early) => {
                if early.len() >= MAX_EARLY_CANCELS {
                    early.clear();
                }
                early.insert(request_id.to_string());
                true
            }
            Err(_) => false,
        }
    }

    pub fn end(&self, request_id: &str) {
        if let Ok(mut cancels) = self.cancels.lock() {
            cancels.remove(request_id);
        }
    }

    /// Spike-only convenience wrapper: hidden window, one minute ceiling, no cancellation.
    #[cfg(debug_assertions)]
    pub async fn fetch(
        &self,
        app: &AppHandle<Wry>,
        url: &str,
        extract: &str,
        force_navigate: bool,
    ) -> FetchOutcome {
        self.fetch_with(
            app,
            url,
            extract,
            force_navigate,
            hard_timeout(),
            want_visible(),
            Arc::new(AtomicBool::new(false)),
        )
        .await
    }

    /// Navigates `url` in the hidden window (unless it is already there) and runs `extract`.
    ///
    /// `timeout` is the hard ceiling for the whole call, including navigation and extraction; it
    /// also caps how long the page may spend loading. `cancel` makes the call return promptly and
    /// frees the window (the next request creates a fresh one).
    pub async fn fetch_with(
        &self,
        app: &AppHandle<Wry>,
        url: &str,
        extract: &str,
        force_navigate: bool,
        timeout: Duration,
        visible: bool,
        cancel: Arc<AtomicBool>,
    ) -> FetchOutcome {
        let started = Instant::now();
        let mut out = FetchOutcome { url: url.to_string(), ..Default::default() };
        let timeout_ms = timeout.as_millis().min(u64::MAX as u128) as u64;

        if cancel.load(Ordering::Relaxed) {
            out.cancelled = true;
            out.error = Some("cancelled".to_string());
            return out;
        }

        // One request at a time: a single hidden window is shared by every caller.
        let mut slot = self.window.lock().await;
        if cancel.load(Ordering::Relaxed) {
            out.cancelled = true;
            out.error = Some("cancelled".to_string());
            out.total_ms = started.elapsed().as_millis() as u64;
            return out;
        }

        let parsed = match Url::parse(url) {
            Ok(u) => u,
            Err(e) => {
                out.error = Some(format!("bad url: {e}"));
                out.total_ms = started.elapsed().as_millis() as u64;
                return out;
            }
        };

        // >= 1 navigation per host per 2 s.
        if let Some(host) = parsed.host_str() {
            let host = host.to_string();
            let wait = {
                let last = self.last_hit.lock().map(|l| l.get(&host).copied()).unwrap_or(None);
                last.map(|t| HOST_MIN_GAP.saturating_sub(t.elapsed()))
            };
            if let Some(wait) = wait {
                if !wait.is_zero() && sleep_cancellable(&cancel, wait).await {
                    out.cancelled = true;
                    out.error = Some("cancelled".to_string());
                    out.total_ms = started.elapsed().as_millis() as u64;
                    return out;
                }
            }
            if let Ok(mut last) = self.last_hit.lock() {
                last.insert(host, Instant::now());
            }
        }

        let id = self.next_id.fetch_add(1, Ordering::Relaxed) + 1;

        // Create the hidden window once, then reuse it.
        let window = if let Some(w) = slot.as_ref() {
            w.clone()
        } else {
            let builder = WebviewWindowBuilder::new(app, WINDOW_LABEL, WebviewUrl::External(parsed.clone()))
                .title("UniWorld fetch")
                .inner_size(1280.0, 900.0)
                .visible(visible)
                .position(if visible { -24000.0 } else { 0.0 }, if visible { -24000.0 } else { 0.0 })
                .focused(false)
                .skip_taskbar(true)
                .resizable(false)
                .initialization_script(NET_HOOK);
            match builder.build() {
                Ok(w) => {
                    out.window_created = true;
                    *slot = Some(w.clone());
                    w
                }
                Err(e) => {
                    out.error = Some(format!("window create failed: {e}"));
                    out.total_ms = started.elapsed().as_millis() as u64;
                    return out;
                }
            }
        };

        if out.window_created {
            // `WebviewUrl::External` on creation often never commits (the document stays on
            // about:blank), so navigate explicitly as well.
            if sleep_cancellable(&cancel, Duration::from_millis(250)).await {
                out.cancelled = true;
                out.error = Some("cancelled".to_string());
                *slot = None;
                return out;
            }
            if let Err(e) = window.navigate(parsed.clone()) {
                out.error = Some(format!("navigate failed: {e}"));
                out.total_ms = started.elapsed().as_millis() as u64;
                return out;
            }
            out.navigated = true;
        } else {
            let current = window.url().ok();
            let here = current.as_ref().map(|u| u.as_str().to_string());
            if force_navigate || here.as_deref() != Some(url) {
                if let Err(e) = window.navigate(parsed.clone()) {
                    out.error = Some(format!("navigate failed: {e}"));
                    out.total_ms = started.elapsed().as_millis() as u64;
                    return out;
                }
                out.navigated = true;
            }
        }

        let boot = boot_js(id, extract, timeout_ms, url);
        let mut nav_attempts: u32 = 0;
        let mut last_nav = Instant::now();

        loop {
            if cancel.load(Ordering::Relaxed) {
                out.cancelled = true;
                out.error = Some("cancelled".to_string());
                // Stop the in-flight navigation and drop the window so the next caller starts on
                // a clean document; aborting must free the resource promptly.
                if let Ok(blank) = Url::parse("about:blank") {
                    let _ = window.navigate(blank);
                }
                *slot = None;
                break;
            }
            if started.elapsed() > timeout {
                out.timed_out = true;
                out.error.get_or_insert_with(|| "hard timeout".to_string());
                break;
            }

            let probe_raw = eval_cb(&window, PROBE_JS).await;
            let probe = probe_raw
                .as_deref()
                .and_then(|raw| serde_json::from_str::<Probe>(raw).ok());

            if let Some(p) = probe.as_ref() {
                if verbose() {
                    eprintln!(
                        "[spike]   poll id={:?} phase={:?} ready={:?} bootSeen={} bootErr={:?} doc={:?} readyState={} target_doc={:?}",
                        p.id, p.phase, p.done, p.boot_seen, p.boot_error, p.doc_title, p.ready_state, p.href
                    );
                }
                if p.id == Some(id) && p.done == Some(true) {
                    out.title = p.title.clone();
                    out.final_url = p.href.clone();
                    out.ready_ms = p.ready_ms;
                    out.page = p.page.clone();
                    if p.ok == Some(true) {
                        if let Some(v) = eval_cb(&window, VALUE_JS).await {
                            // `VALUE_JS` returns a JSON *string*; the callback wraps it in
                            // another JSON layer.
                            let inner = match serde_json::from_str::<serde_json::Value>(&v) {
                                Ok(serde_json::Value::String(inner)) => Some(inner),
                                Ok(other) => Some(other.to_string()),
                                Err(_) => None,
                            };
                            if let Some(inner) = inner {
                                if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(&inner) {
                                    out.value = parsed.get("value").cloned();
                                }
                            }
                        }
                    } else {
                        out.error = p.error.clone();
                    }
                    break;
                }
                if p.boot_error.is_some() {
                    out.error = p.boot_error.clone();
                }
            } else if verbose() {
                eprintln!("[spike]   probe unusable: {:?}", probe_raw.as_deref().map(|v| v.chars().take(100).collect::<String>()));
            }

            // The initial `WebviewUrl::External` load occasionally never commits (document stays
            // on about:blank). Re-issue the navigation, at most 4 times, never faster than 3 s.
            let stuck = probe
                .as_ref()
                .map(|p| p.href.as_deref().map(|h| h.starts_with("about:")).unwrap_or(false))
                .unwrap_or(false);
            if stuck && last_nav.elapsed() > Duration::from_secs(3) && nav_attempts < 4 {
                nav_attempts += 1;
                last_nav = Instant::now();
                let _ = window.navigate(parsed.clone());
                out.navigated = true;
                if verbose() {
                    eprintln!("[spike]   re-navigating (attempt {nav_attempts}) after about:blank");
                }
            }

            // Keep the boot script present: the document may have been replaced by a redirect.
            let _ = window.as_ref().eval(boot.clone());
            out.window_visible = window.is_visible().unwrap_or(false);
            if sleep_cancellable(&cancel, POLL).await {
                continue; // the top of the loop handles the cancelled state
            }
        }

        out.nav_attempts = nav_attempts;
        if out.final_url.is_none() {
            out.final_url = window.url().ok().map(|u| u.as_str().to_string());
        }
        out.window_visible = window.is_visible().unwrap_or(false);
        out.total_ms = started.elapsed().as_millis() as u64;
        out
    }
}

/// Sleeps for `dur`, returning `true` as soon as `cancel` flips.
async fn sleep_cancellable(cancel: &AtomicBool, dur: Duration) -> bool {
    if cancel.load(Ordering::Relaxed) {
        return true;
    }
    tokio::select! {
        _ = tokio::time::sleep(dur) => false,
        _ = async {
            while !cancel.load(Ordering::Relaxed) {
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        } => true,
    }
}

async fn eval_cb(window: &WebviewWindow<Wry>, js: &str) -> Option<String> {
    let webview: &Webview<Wry> = window.as_ref();
    let (tx, rx) = oneshot::channel::<String>();
    let tx = Mutex::new(Some(tx));
    webview
        .eval_with_callback(js, move |value| {
            if let Ok(mut guard) = tx.lock() {
                if let Some(tx) = guard.take() {
                    let _ = tx.send(value);
                }
            }
        })
        .ok()?;
    match tokio::time::timeout(EVAL_TIMEOUT, rx).await {
        Ok(Ok(v)) => Some(v),
        _ => None,
    }
}

// ---------------------------------------------------------------------------------------------
// Commands.
// ---------------------------------------------------------------------------------------------

/// Navigates the hidden window and returns the JSON value `script` resolves to.
#[tauri::command]
pub async fn webview_fetch(
    app: AppHandle<Wry>,
    browser: State<'_, HiddenBrowser>,
    url: String,
    script: String,
    timeout_ms: Option<u64>,
    request_id: String,
) -> Result<FetchOutcome, String> {
    // The window is a real page; only public https documents may load in it, so the command
    // cannot be used to read `file:` URLs or reach a service on the user's machine.
    let parsed = Url::parse(&url).map_err(|e| format!("bad url: {e}"))?;
    if parsed.scheme() != "https" {
        return Err("only https pages can be fetched".to_string());
    }
    if parsed.host_str().map(crate::net::blocked_host).unwrap_or(true) {
        return Err("local and private addresses are not allowed".to_string());
    }
    let timeout = Duration::from_millis(
        timeout_ms
            .unwrap_or(DEFAULT_READY_TIMEOUT_MS)
            .clamp(1_000, 120_000),
    );
    let cancel = browser.begin(&request_id);
    let out = browser
        .fetch_with(&app, &url, &script, false, timeout, false, cancel)
        .await;
    browser.end(&request_id);
    Ok(out)
}

/// Aborts the request with this id. Safe to call for an unknown id (returns false).
#[tauri::command]
pub fn webview_cancel(browser: State<'_, HiddenBrowser>, request_id: String) -> bool {
    browser.cancel(&request_id)
}

// ---------------------------------------------------------------------------------------------
// W0.2 spike: dev-only scenarios, driven by `UNIWORLD_SPIKE`.
// ---------------------------------------------------------------------------------------------

#[cfg(debug_assertions)]
pub fn maybe_spawn_spike(app: &AppHandle<Wry>) {
    let mode = match std::env::var("UNIWORLD_SPIKE") {
        Ok(v) if !v.is_empty() && v != "0" => v,
        _ => return,
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        eprintln!("[spike] start mode={mode}");
        let data = run_spike(&app, &mode).await;
        let path = report_path();
        match std::fs::write(&path, serde_json::to_string_pretty(&data).unwrap_or_default()) {
            Ok(()) => eprintln!("[spike] wrote {}", path.display()),
            Err(e) => eprintln!("[spike] write {} failed: {e}", path.display()),
        }
        app.exit(0);
    });
}

#[cfg(not(debug_assertions))]
pub fn maybe_spawn_spike(_app: &AppHandle<Wry>) {}

#[cfg(debug_assertions)]
fn report_path() -> std::path::PathBuf {
    if let Ok(p) = std::env::var("UNIWORLD_SPIKE_OUT") {
        return std::path::PathBuf::from(p);
    }
    std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap_or(std::path::Path::new("."))
        .join(".plans/w0-2-spike-last-run.json")
}

#[cfg(debug_assertions)]
fn want(key: &str) -> bool {
    match std::env::var("UNIWORLD_SPIKE_ONLY") {
        Ok(v) => v.split(',').any(|k| k.trim() == key),
        Err(_) => true,
    }
}

#[cfg(debug_assertions)]
fn log_outcome(label: &str, o: &FetchOutcome) {
    eprintln!(
        "[spike] {label}: got_value={} ready_ms={:?} total_ms={} title={:?} url={:?} err={:?}",
        o.value.is_some(),
        o.ready_ms,
        o.total_ms,
        o.title,
        o.final_url,
        o.error
    );
}

#[cfg(debug_assertions)]
async fn run_spike(app: &AppHandle<Wry>, mode: &str) -> serde_json::Value {
    let browser = HiddenBrowser::default();
    let mut scenarios: Vec<serde_json::Value> = Vec::new();
    let listing_url = "https://www.bachelorsportal.com/search/bachelor/germany";
    let mut listing_value: Option<serde_json::Value> = None;
    let mut page2_url: Option<String> = None;

    if want("smoke") {
        let o = browser
            .fetch(app, "https://www.bachelorsportal.com/robots.txt", script_smoke(), true)
            .await;
        log_outcome("smoke", &o);
        scenarios.push(scenario("smoke", &o));
    }

    // a. listing page
    if want("a") || want("b") || want("c") {
        let o = browser.fetch(app, listing_url, script_listing(), false).await;
        log_outcome("a) listing", &o);
        if want("a") {
            scenarios.push(scenario("a_listing", &o));
        }
        listing_value = o.value.clone();
    }

    // c. filters, same document (no navigation)
    if want("c") {
        let o = browser
            .fetch(app, listing_url, &script_filters(mode), false)
            .await;
        log_outcome("c) filters", &o);
        scenarios.push(scenario("c_filters", &o));
    }

    // b. pagination: discover the page-2 URL from page 1, then fetch it.
    if want("b") {
        if let Some(v) = listing_value.as_ref() {
            let pag = v.get("pagination").and_then(|p| p.as_array()).cloned().unwrap_or_default();
            for e in &pag {
                let href = e.get("href").and_then(|h| h.as_str()).unwrap_or("");
                let text = e.get("text").and_then(|t| t.as_str()).unwrap_or("").trim();
                if href.is_empty() || href.starts_with('#') || href.starts_with("javascript:") {
                    continue;
                }
                if href.contains("page=2") || href.contains("/page/2") || text == "2" {
                    page2_url = Some(if href.starts_with("http") {
                        href.to_string()
                    } else {
                        format!("https://www.bachelorsportal.com{href}")
                    });
                    break;
                }
            }
        }
        let target = page2_url
            .clone()
            .unwrap_or_else(|| format!("{listing_url}?page=2"));
        let o = browser.fetch(app, &target, script_listing_light(), true).await;
        log_outcome("b) pagination", &o);
        let mut sc = scenario("b_pagination", &o);
        let first_of = |v: &serde_json::Value, key: &str| -> Vec<String> {
            v.get(key)
                .and_then(|c| c.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|c| c.get("href").and_then(|h| h.as_str()).map(|s| s.to_string()))
                        .collect()
                })
                .unwrap_or_default()
        };
        if let (Some(v1), Some(v2)) = (listing_value.as_ref(), o.value.as_ref()) {
            let p1 = first_of(v1, "cards");
            let p2 = first_of(v2, "firstCards");
            sc["compare"] = serde_json::json!({
                "page1_first_href": p1.first(),
                "page2_first_href": p2.first(),
                "same_first_card": p1.first().is_some() && p1.first() == p2.first(),
                "page1_cards": p1.len(),
                "page2_cards": p2.len(),
            });
        }
        scenarios.push(sc);
    }

    // e. sitemap, fetched from BP page context (same origin, no CORS).
    if want("e") {
        let base = page2_url.clone().unwrap_or_else(|| listing_url.to_string());
        let o = browser.fetch(app, &base, script_sitemap(), false).await;
        log_outcome("e) sitemap", &o);
        scenarios.push(scenario("e_sitemap", &o));
    }

    // d. programme page + currency pinning
    if want("d") || want("d2") {
        let programme_url = "https://www.bachelorsportal.com/studies/12950/criminology.html";
        let o = browser.fetch(app, programme_url, script_programme(), true).await;
        log_outcome("d) programme", &o);
        if want("d") {
            scenarios.push(scenario("d_programme", &o));
        }
        if want("d2") && o.value.is_some() {
            let c = browser.fetch(app, programme_url, script_currency(), false).await;
            log_outcome("d2) currency", &c);
            scenarios.push(scenario("d2_currency", &c));
        }
    }

    // d3. Currency selector on the listing page (the pill lives there, not on programme pages).
    if want("d3") {
        let o = browser.fetch(app, listing_url, script_currency(), false).await;
        log_outcome("d3) currency (listing)", &o);
        scenarios.push(scenario("d3_currency_listing", &o));
    }

    // h. Where do the FX rates come from? Drop the cached table and reload.
    if want("h") {
        let o = browser.fetch(app, listing_url, script_rates(), false).await;
        log_outcome("h) rates", &o);
        scenarios.push(scenario("h_rates", &o));
    }

    // g. BP's own search JSON API, called from a BP page.
    if want("g") {
        let o = browser.fetch(app, listing_url, script_bp_api(), false).await;
        log_outcome("g) bp api", &o);
        scenarios.push(scenario("g_bp_api", &o));
    }

    // f. DAAD JSON from a DAAD page context.
    let daad_url = "https://www2.daad.de/deutschland/studienangebote/international-programmes/en/";
    if want("f") {
        let o = browser.fetch(app, daad_url, script_daad_page(), true).await;
        log_outcome("f) daad page", &o);
        scenarios.push(scenario("f_daad_page", &o));
    }
    if want("f2") {
        let o = browser.fetch(app, daad_url, script_daad_api(), false).await;
        log_outcome("f2) daad api", &o);
        scenarios.push(scenario("f2_daad_api", &o));
    }

    serde_json::json!({
        "mode": mode,
        "started": unix_now(),
        "platform": format!("{} {}", std::env::consts::OS, std::env::consts::ARCH),
        "user_agent_override": std::env::var("UNIWORLD_SPIKE_UA").ok(),
        "only": std::env::var("UNIWORLD_SPIKE_ONLY").ok(),
        "scenarios": scenarios,
    })
}

#[cfg(debug_assertions)]
fn script_smoke() -> &'static str {
    r#"async function () {
  return { title: document.title, href: location.href, readyState: document.readyState,
           hasTauriInternals: typeof window.__TAURI_INTERNALS__,
           text: (document.body ? document.body.innerText : "").slice(0, 200) };
}"#
}

#[cfg(debug_assertions)]
fn unix_now() -> String {
    // No chrono dependency: seconds since the Unix epoch is enough for a spike log.
    match std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH) {
        Ok(d) => format!("unix:{}", d.as_secs()),
        Err(_) => "unknown".to_string(),
    }
}

#[cfg(debug_assertions)]
fn scenario(name: &str, outcome: &FetchOutcome) -> serde_json::Value {
    serde_json::json!({
        "name": name,
        "ok": outcome.error.is_none() && outcome.value.is_some(),
        "url": outcome.url,
        "final_url": outcome.final_url,
        "title": outcome.title,
        "ready_ms": outcome.ready_ms,
        "total_ms": outcome.total_ms,
        "timed_out": outcome.timed_out,
        "error": outcome.error,
        "window_created": outcome.window_created,
        "window_visible": outcome.window_visible,
        "navigated": outcome.navigated,
        "nav_attempts": outcome.nav_attempts,
        "page": outcome.page,
        "value": outcome.value,
    })
}

// ---------------------------------------------------------------------------------------------
// Extraction scripts. Each one is an expression evaluating to an async function.
// ---------------------------------------------------------------------------------------------

#[cfg(debug_assertions)]
fn script_listing() -> &'static str {
    r#"async function () {
  function uniq(a) { var seen = {}, out = []; for (var i = 0; i < a.length; i++) { var k = a[i]; if (!seen[k]) { seen[k] = 1; out.push(k); } } return out; }
  function text(el) { return ((el && (el.innerText || el.textContent)) || "").trim(); }
  var body = document.body ? (document.body.innerText || "") : "";
  var anchors = Array.prototype.slice.call(document.querySelectorAll('a[href*="/studies/"]'));
  var hrefs = uniq(anchors.map(function (a) { return a.getAttribute("href"); }));
  var out = {
    href: location.href,
    title: document.title,
    ua: navigator.userAgent,
    readyState: document.readyState,
    bodyChars: body.length,
    bodyHead: body.slice(0, 2500),
    anchorCount: anchors.length,
    uniqueStudyHrefs: hrefs.length,
    studyHrefsSample: hrefs.slice(0, 10),
    countHints: (body.match(/\b\d[\d.,]*\s*(?:results?|programmes?|bachelors?|courses?)\b/gi) || []).slice(0, 8)
  };
  var rows = [];
  for (var i = 0; i < anchors.length && rows.length < 12; i++) {
    var a = anchors[i];
    var box = a.closest("li, article, tr, div[class*=result], div[class*=card], div[class*=programme], div[class*=study], div[class*=item], div[class*=entry]") || a.parentElement;
    if (!box) continue;
    var lines = (box.innerText || "").split("\n").map(function (s) { return s.trim(); }).filter(Boolean);
    var uni = box.querySelector('a[href*="/universities/"]');
    rows.push({
      title: text(a).slice(0, 200),
      url: a.getAttribute("href"),
      university: uni ? { name: text(uni).slice(0, 120), url: uni.getAttribute("href") } : null,
      lines: lines.slice(0, 12),
      boxClass: (box.className || "").toString().slice(0, 120),
      boxHtml: (box.outerHTML || "").slice(0, 700)
    });
  }
  out.rows = rows;
  var containers = document.querySelectorAll('[class*=result], [id*=result], [class*=search], [id*=search]');
  out.containers = Array.prototype.slice.call(containers).slice(0, 4).map(function (e) {
    return { tag: e.tagName, id: e.id || null, cls: (e.className || "").toString().slice(0, 120), html: (e.outerHTML || "").slice(0, 800) };
  });
  var pag = document.querySelectorAll('a[rel=next], a[href*="page="], a[href*="page/"], [class*=pagination] a, [class*=pagination] button, nav a, nav button');
  out.paginationHtml = (function () {
    var el = document.querySelector("[class*=Pagination], [class*=Paginator], nav[aria-label], [class*=LoadMore]");
    return el ? (el.outerHTML || "").slice(0, 3000) : null;
  })();
  out.pagination = Array.prototype.slice.call(pag).slice(0, 25).map(function (e) {
    return { tag: e.tagName, text: text(e).slice(0, 40), href: e.getAttribute ? e.getAttribute("href") : null,
             aria: e.getAttribute ? e.getAttribute("aria-label") : null, cls: ((e.className || "") + "").slice(0, 80) };
  });
  var scope = document.querySelectorAll('[class*=filter], [id*=filter], aside, form, [class*=facet], [class*=refine], [class*=sidebar]');
  out.filterScopeCount = scope.length;
  var controls = document.querySelectorAll('input, select, button, [role=checkbox], [role=option], [role=button], [aria-expanded], label');
  out.controlCount = controls.length;
  out.filterControls = Array.prototype.slice.call(controls).slice(0, 140).map(function (e) {
    var t = (e.innerText || e.value || e.getAttribute("aria-label") || "").toString().trim().replace(/\s+/g, " ").slice(0, 60);
    return { tag: e.tagName, type: e.getAttribute("type"), id: e.id || null, name: e.getAttribute("name"),
             role: e.getAttribute("role"), cls: ((e.className || "") + "").slice(0, 80), text: t,
             checked: e.checked === true, expanded: e.getAttribute("aria-expanded") };
  });
  out.filterPanelHtml = Array.prototype.slice.call(scope).slice(0, 3).map(function (e) { return (e.outerHTML || "").slice(0, 3000); });
  out.anchorAncestors = anchors.slice(0, 3).map(function (a) {
    var chain = [], el = a;
    for (var d = 0; el && d < 7; d++) {
      chain.push(el.tagName.toLowerCase() + (el.className ? "." + String(el.className).trim().replace(/\s+/g, ".").slice(0, 90) : ""));
      el = el.parentElement;
    }
    return chain;
  });
  out.filtersHtml = (function () {
    var f = document.querySelector("article.Filters");
    return f ? (f.outerHTML || "").slice(0, 24000) : null;
  })();
  out.filterSections = Array.prototype.slice.call(document.querySelectorAll("article.Filters section")).slice(0, 20).map(function (sec) {
    var title = sec.querySelector(".Label, .Header, h2, h3, .SectionTitle, .FacetHeader");
    var opts = sec.querySelectorAll("label, input[type=checkbox], li, button");
    return { cls: ((sec.className || "") + "").slice(0, 80), title: title ? (title.innerText || "").trim().slice(0, 60) : null,
             optionCount: opts.length,
             options: Array.prototype.slice.call(opts).slice(0, 8).map(function (o) { return (o.innerText || o.value || o.getAttribute("aria-label") || "").trim().replace(/\s+/g, " ").slice(0, 50); }) };
  });
  out.cardCount = document.querySelectorAll("section.Card.ProgrammeCard").length;
  out.cards = Array.prototype.slice.call(document.querySelectorAll("section.Card.ProgrammeCard")).slice(0, 10).map(function (card) {
    var a = card.querySelector('a[href*="/studies/"]');
    var uni = card.querySelector('a[href*="/universities/"]');
    var lines = ((card.innerText || "")).split("\n").map(function (x) { return x.trim(); }).filter(Boolean);
    return {
      href: a ? a.getAttribute("href") : null,
      university: uni ? { text: (uni.innerText || "").trim().slice(0, 120), href: uni.getAttribute("href") } : null,
      lines: lines.slice(0, 18),
      html: (card.outerHTML || "").slice(0, 1200)
    };
  });
  out.headingTexts = Array.prototype.slice.call(document.querySelectorAll("h1, h2, h3, [class*=Title], [class*=Count], [class*=Heading], [class*=Result]"))
    .filter(function (e) { var t = (e.innerText || "").trim(); return t.length > 0 && t.length < 120 && /\d|degree|programme/i.test(t); })
    .slice(0, 10).map(function (e) { return { tag: e.tagName, cls: ((e.className || "") + "").slice(0, 70), text: e.innerText.trim().replace(/\s+/g, " ").slice(0, 110) }; });
  out.resultCardClasses = (function () {
    var seen = {};
    anchors.forEach(function (a) {
      var el = a;
      for (var d = 0; el && d < 8; d++) {
        var c = String(el.className || "");
        if (/card|result|programme|study|listing/i.test(c)) seen[el.tagName + "." + c.slice(0, 100)] = (seen[el.tagName + "." + c.slice(0, 100)] || 0) + 1;
        el = el.parentElement;
      }
    });
    return Object.keys(seen).slice(0, 20);
  })();
  out.net = (window.__uniworld_net || []).slice(-40);
  out.cookie = document.cookie;
  out.navTiming = (function () {
    try { var n = performance.getEntriesByType("navigation")[0];
          return n ? { dcl: Math.round(n.domContentLoadedEventEnd), load: Math.round(n.loadEventEnd), type: n.type } : null; }
    catch (e) { return null; }
  })();
  out.tauriInternals = typeof window.__TAURI_INTERNALS__;
  out.ipcProbe = await (async function () {
    if (typeof window.__TAURI_INTERNALS__ === "undefined" || !window.__TAURI_INTERNALS__.invoke) return "no-internals";
    try { await window.__TAURI_INTERNALS__.invoke("__uniworld_acl_probe__", {}); return "invoked?!";
    } catch (e) { return String(e).slice(0, 300); } })();
  return out;
}"#
}

#[cfg(debug_assertions)]
fn script_listing_light() -> &'static str {
    r#"async function () {
  var body = document.body ? (document.body.innerText || "") : "";
  var anchors = Array.prototype.slice.call(document.querySelectorAll('a[href*="/studies/"]'));
  function text(el) { return ((el && (el.innerText || el.textContent)) || "").trim(); }
  return {
    href: location.href,
    title: document.title,
    anchorCount: anchors.length,
    uniqueStudyHrefs: (function () { var s = {}; anchors.forEach(function (a) { s[a.getAttribute("href")] = 1; }); return Object.keys(s).length; })(),
    countHints: (body.match(/\b\d[\d.,]*\s*(?:results?|programmes?|bachelors?|courses?)\b/gi) || []).slice(0, 8),
    cardCount: document.querySelectorAll("section.Card.ProgrammeCard").length,
    firstCards: Array.prototype.slice.call(document.querySelectorAll("section.Card.ProgrammeCard")).slice(0, 5).map(function (card) {
      var a = card.querySelector('a[href*="/studies/"]');
      var lines = ((card.innerText || "")).split("\n").map(function (x) { return x.trim(); }).filter(Boolean);
      return { href: a ? a.getAttribute("href") : null, lines: lines.slice(0, 10) };
    }),
    firstRows: anchors.slice(0, 5).map(function (a) { return { title: text(a).slice(0, 160), href: a.getAttribute("href") }; }),
    bodyHead: body.slice(0, 800),
    pagination: Array.prototype.slice.call(document.querySelectorAll('a[rel=next], a[href*="page="], [class*=pagination] a, [class*=pagination] button')).slice(0, 12).map(function (e) {
      return { tag: e.tagName, text: text(e).slice(0, 30), href: e.getAttribute ? e.getAttribute("href") : null };
    }),
    net: (window.__uniworld_net || []).slice(-25),
    navTiming: (function () { try { var n = performance.getEntriesByType("navigation")[0];
      return n ? { dcl: Math.round(n.domContentLoadedEventEnd), load: Math.round(n.loadEventEnd) } : null; } catch (e) { return null; } })()
  };
}"#
}

#[cfg(debug_assertions)]
fn script_filters(mode: &str) -> String {
    let probe_only = if mode == "probe" { "true" } else { "false" };
    r#"async function (ID) {
  var PROBE_ONLY = __PROBE_ONLY__;
  var log = [];
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function txt(el) { return ((el && (el.innerText || el.textContent)) || "").trim().replace(/\s+/g, " "); }
  function cards(n) {
    return Array.prototype.slice.call(document.querySelectorAll("section.Card.ProgrammeCard")).slice(0, n).map(function (card) {
      var a = card.querySelector('a[href*="/studies/"]');
      var lines = ((card.innerText || "")).split("\n").map(function (x) { return x.trim(); }).filter(Boolean);
      return { href: a ? a.getAttribute("href") : null, lines: lines.slice(0, 10) };
    });
  }
  function count() { return document.querySelectorAll("section.Card.ProgrammeCard").length; }
  function headings() {
    return Array.prototype.slice.call(document.querySelectorAll("h1, h2, [class*=Count], [class*=Total], [class*=Heading]"))
      .map(txt).filter(function (t) { return /\d/.test(t) && t.length < 130; }).slice(0, 6);
  }
  function titleCount() { try { var m = document.title.match(/^[\d.,k]+/); return m ? m[0] : null; } catch (e) { return null; } }
  function chips() { return Array.prototype.slice.call(document.querySelectorAll("article.Filters .Chip")).map(txt); }
  function realClick(el) {
    if (!el) return false;
    try {
      ["pointerdown", "mousedown", "pointerup", "mouseup", "click"].forEach(function (type) {
        el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, composed: true, view: window }));
      });
      return true;
    } catch (e) { log.push("realClick err " + e); return false; }
  }
  function accordion(title) {
    var secs = Array.prototype.slice.call(document.querySelectorAll("article.Filters section.Accordion"));
    for (var i = 0; i < secs.length; i++) {
      var t = secs[i].querySelector("div.Header span.Title");
      if (t && txt(t).toLowerCase().indexOf(title.toLowerCase()) === 0) return secs[i];
    }
    return null;
  }
  function optionsOf(sec) {
    return sec ? Array.prototype.slice.call(sec.querySelectorAll("label.SelectItem, li.multiselect-option, input[type=checkbox], button, a")) : [];
  }
  function describeOptions(sec) {
    return optionsOf(sec).slice(0, 40).map(function (e) {
      return { tag: e.tagName, cls: ((e.className || "") + "").slice(0, 50), text: txt(e).slice(0, 60), checked: e.checked === true };
    });
  }
  function bodyChildren(sec) { var b = sec && sec.querySelector("div.BodyContent"); return b ? b.children.length : -1; }
  function openAccordion(title) {
    var sec = accordion(title);
    if (sec && bodyChildren(sec) <= 0) realClick(sec.querySelector("div.Header") || sec);
    return sec;
  }
  function waitOptions(sec, ms) {
    return (async function () {
      var waited = 0;
      while (waited < (ms || 6000)) {
        if (bodyChildren(sec) > 0 && optionsOf(sec).length > 0) break;
        await sleep(250); waited += 250;
      }
      return waited;
    })();
  }
  function pick(label) {
    // Prefer the LABEL element of a facet option whose text starts with `label`.
    var rx = new RegExp("^" + label, "i");
    var sec = accordion("Field of Study") || accordion("Tuition Fee");
    var opts = Array.prototype.slice.call(document.querySelectorAll("label.SelectItem"));
    return opts.filter(function (e) { return rx.test(txt(e)); })[0] || null;
  }

  var keyPrefix = "__uniworld_clicked_";
  var KEY = keyPrefix + ID;
  var previously = null;
  try { previously = sessionStorage.getItem(KEY); } catch (e) {}
  var navLog = (window.__uniworld_nav || []).slice(-20);

  var out = {
    mode: PROBE_ONLY ? "probe" : "click",
    id: ID,
    pageReloaded: previously !== null,
    previousMarker: previously,
    url: location.href,
    title: document.title,
    titleCount: titleCount(),
    headings: headings(),
    cards: count(),
    chips: chips(),
    navLog: navLog,
    errors: (window.__uniworld_errors || []).slice(0, 10)
  };

  if (previously !== null) {
    out.note = "this document was reached after a click in an earlier document (marker survived)";
    out.firstCards = cards(5);
    out.net = (window.__uniworld_net || []).slice(-40);
    return out;
  }

  if (PROBE_ONLY) {
    out.sections = Array.prototype.slice.call(document.querySelectorAll("article.Filters section.Accordion")).map(function (sec) {
      var t = sec.querySelector("div.Header span.Title"); return { title: t ? txt(t) : null };
    });
    var fs0 = openAccordion("Field of Study");
    await waitOptions(fs0, 6000);
    out.fieldOptions = describeOptions(fs0);
    out.layout = (function () {
      var r = document.body.getBoundingClientRect();
      return { viewport: [window.innerWidth, window.innerHeight], body: [Math.round(r.width), Math.round(r.height)] };
    })();
    var tf0 = openAccordion("Tuition Fee");
    await waitOptions(tf0, 6000);
    out.tuitionOptions = describeOptions(tf0);
    out.net = (window.__uniworld_net || []).slice(-40);
    return out;
  }

  // ---- click mode ----
  var netStart = (window.__uniworld_net || []).length;
  var fs = openAccordion("Field of Study");
  var waited = await waitOptions(fs, 8000);
  log.push("field options appeared after " + waited + "ms");
  out.fieldOptions = describeOptions(fs);
  out.netAfterFieldExpand = (window.__uniworld_net || []).slice(netStart);

  var cs = pick("Computer\\s+Sciences?");
  log.push("cs option: " + (cs ? txt(cs).slice(0, 60) : "NONE"));
  if (cs) {
    try { sessionStorage.setItem(KEY, "field:" + txt(cs).slice(0, 40)); } catch (e) {}
    realClick(cs.querySelector("input") || cs);
    log.push("clicked cs");
    await sleep(3500);
  }
  out.afterField = {
    cards: count(), url: location.href, titleCount: titleCount(), headings: headings(), chips: chips(),
    firstCards: cards(3), navLog: (window.__uniworld_nav || []).slice(-10)
  };
  out.netAfterFieldClick = (window.__uniworld_net || []).slice(netStart);

  // Tuition facet
  var tf = openAccordion("Tuition Fee");
  var waited2 = await waitOptions(tf, 6000);
  log.push("tuition options appeared after " + waited2 + "ms");
  out.tuitionOptions = describeOptions(tf);
  var free = optionsOf(tf).filter(function (e) { return /\bfree\b|no tuition|tuition[- ]free|^0\b|zero/i.test(txt(e)); })[0];
  log.push("free option: " + (free ? txt(free).slice(0, 50) : "NONE"));
  if (free) {
    try { sessionStorage.setItem(KEY + "_fee", "tuition:" + txt(free).slice(0, 30)); } catch (e) {}
    realClick(free.querySelector("input") || free);
    await sleep(3500);
  }
  out.afterAll = {
    cards: count(), url: location.href, titleCount: titleCount(), headings: headings(), chips: chips(),
    firstCards: cards(3), navLog: (window.__uniworld_nav || []).slice(-10)
  };
  out.log = log;
  out.netAll = (window.__uniworld_net || []).slice(netStart);
  return out;
}"#
    .replace("__PROBE_ONLY__", probe_only)
}

#[cfg(debug_assertions)]
fn script_sitemap() -> &'static str {
    r#"async function () {
  var out = { href: location.href, results: [] };
  var urls = [
    "/sitemaps/studies/studies-part-0.xml",
    "https://www.bachelorsportal.com/sitemaps/studies/studies-part-0.xml",
    "/sitemaps/search.xml"
  ];
  for (var i = 0; i < urls.length; i++) {
    var rec = { url: urls[i], status: null, ct: null, bytes: 0, ms: null, locCount: null, gz: false, sample: null, error: null };
    try {
      var t0 = performance.now();
      var r = await fetch(urls[i], { credentials: "include" });
      var buf = await r.arrayBuffer();
      rec.status = r.status;
      rec.ct = r.headers.get("content-type");
      rec.bytes = buf.byteLength;
      var u8 = new Uint8Array(buf);
      rec.gz = u8.length > 2 && u8[0] === 0x1f && u8[1] === 0x8b;
      var text = new TextDecoder("utf-8").decode(u8);
      rec.locCount = (text.match(/<loc>/g) || []).length;
      rec.sample = text.slice(0, 400);
      rec.ms = Math.round(performance.now() - t0);
    } catch (e) { rec.error = String(e); }
    out.results.push(rec);
  }
  out.net = (window.__uniworld_net || []).slice(-6);
  return out;
}"#
}

#[cfg(debug_assertions)]
fn script_programme() -> &'static str {
    r#"async function () {
  var body = document.body ? (document.body.innerText || "") : "";
  function text(el) { return ((el && (el.innerText || el.textContent)) || "").trim().replace(/\s+/g, " "); }
  var pairs = [];
  Array.prototype.slice.call(document.querySelectorAll("table tr")).forEach(function (tr) {
    var cells = tr.querySelectorAll("th,td");
    if (cells.length >= 2) pairs.push({ k: text(cells[0]).slice(0, 80), v: text(cells[1]).slice(0, 300) });
  });
  Array.prototype.slice.call(document.querySelectorAll("dl")).forEach(function (dl) {
    var dts = dl.querySelectorAll("dt"), dds = dl.querySelectorAll("dd");
    for (var i = 0; i < Math.min(dts.length, dds.length); i++) pairs.push({ k: text(dts[i]).slice(0, 80), v: text(dds[i]).slice(0, 300) });
  });
  var jsonLd = [];
  Array.prototype.slice.call(document.querySelectorAll('script[type="application/ld+json"]')).forEach(function (s) {
    try { jsonLd.push(JSON.parse(s.textContent)); } catch (e) { jsonLd.push({ raw: (s.textContent || "").slice(0, 1500) }); }
  });
  return {
    href: location.href,
    title: document.title,
    bodyChars: body.length,
    bodyText: body.slice(0, 6000),
    pairs: pairs.slice(0, 40),
    money: (body.match(/(?:€|EUR|\$|USD|£|GBP|CHF|SEK|NOK|DKK)\s?[\d.,]+(?:\s?(?:per|\/)\s?(?:year|semester|month|academic year))?|[\d.,]+\s?(?:€|EUR|USD|\$|£|GBP|CHF)/g) || []).slice(0, 10),
    universityLinks: Array.prototype.slice.call(document.querySelectorAll('a[href*="/universities/"]')).slice(0, 3).map(function (a) { return { text: text(a).slice(0, 120), href: a.getAttribute("href") }; }),
    jsonLd: jsonLd.slice(0, 3),
    currencyControls: Array.prototype.slice.call(document.querySelectorAll("select, select option, [class*=currency], [id*=currency], [data-currency], button")).filter(function (e) {
      var t = (text(e) + " " + (e.id || "") + " " + ((e.className || "") + "") + " " + (e.getAttribute("data-currency") || "")).toLowerCase();
      return /currency|eur|usd|gbp|€|\$|£/.test(t);
    }).slice(0, 40).map(function (e) { return { tag: e.tagName, id: e.id || null, cls: ((e.className || "") + "").slice(0, 80), text: text(e).slice(0, 80), value: e.value || null }; }),
    currencyAttr: (document.documentElement.getAttribute("data-currency") || null),
    htmlLang: document.documentElement.lang || null,
    cookie: document.cookie,
    localStorageKeys: (function () { try { return Object.keys(localStorage).slice(0, 20); } catch (e) { return null; } })(),
    navTiming: (function () { try { var n = performance.getEntriesByType("navigation")[0];
      return n ? { dcl: Math.round(n.domContentLoadedEventEnd), load: Math.round(n.loadEventEnd) } : null; } catch (e) { return null; } })(),
    net: (window.__uniworld_net || []).slice(-25)
  };
}"#
}

#[cfg(debug_assertions)]
fn script_currency() -> &'static str {
    r##"async function (ID) {
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function txt(el) { return ((el && (el.innerText || el.textContent)) || "").trim().replace(/\s+/g, " "); }
  function vis(el) {
    try { var r = el.getBoundingClientRect(); return r.width > 1 && r.height > 1; } catch (e) { return false; }
  }
  function realClick(el) {
    if (!el) return false;
    try {
      ["pointerdown", "mousedown", "pointerup", "mouseup", "click"].forEach(function (type) {
        el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, composed: true, view: window }));
      });
      return true;
    } catch (e) { return false; }
  }
  function snapshot() {
    return {
      currencyText: txt(document.querySelector(".js-currencyText")),
      currencyData: document.querySelector(".js-currencyText") ? document.querySelector(".js-currencyText").getAttribute("data-currency-text") : null,
      amounts: Array.prototype.slice.call(document.querySelectorAll(".js-currencyAmount")).slice(0, 8).map(txt),
      tuitionLine: (function () {
        var b = document.body ? document.body.innerText : "";
        var i = b.indexOf("Tuition fee");
        return i >= 0 ? b.slice(i, i + 120).replace(/\n+/g, " | ") : null;
      })(),
      money: ((document.body ? document.body.innerText : "").match(/(?:€|EUR|\$|USD|£|GBP|SEK|CHF)\s?[\d.,]+|[\d.,]+\s?(?:€|EUR|USD|\$|£|GBP|SEK|CHF)/g) || []).slice(0, 8),
      cookieKeys: document.cookie.split("; ").map(function (c) { return c.split("=")[0]; }),
      storageKeys: (function () { try { return Object.keys(localStorage); } catch (e) { return []; } })()
    };
  }
  var out = { href: location.href, before: snapshot(), steps: [] };
  out.rates = (function () {
    try {
      var raw = localStorage.getItem("CurrencyRateRepository/rates");
      if (!raw) return null;
      var outer = JSON.parse(raw);
      var inner = typeof outer.data === "string" ? JSON.parse(outer.data) : outer.data;
      return { source: inner.source, count: Object.keys(inner.rates || {}).length,
               usd: inner.rates && inner.rates.USD, eur: inner.rates && inner.rates.EUR, sek: inner.rates && inner.rates.SEK };
    } catch (e) { return String(e); }
  })();

  var netStart = (window.__uniworld_net || []).length;
  var btn = document.querySelector("button.CurrencySelectorBtn")
         || document.querySelector(".js-showLocalizationPreferences")
         || document.querySelector("#FooterLocalizationButton button");
  out.steps.push("selector: " + (btn ? (btn.className + " / " + txt(btn)) : "NONE"));
  if (btn) {
    realClick(btn);
    await sleep(1200);
    var panel = document.querySelector("#LocalizationSettings") || document.querySelector("[class*=PopupContent]");
    out.panel = panel ? { cls: ((panel.className || "") + "").slice(0, 80),
                          html: (panel.outerHTML || "").slice(0, 6000),
                          visible: vis(panel) } : null;
    var scope = panel || document;
    var combos = Array.prototype.slice.call(scope.querySelectorAll(".MultiSelectWrapper, [role=combobox], .MultiSelect, .MultiSelectLabel"));
    out.combos = combos.slice(0, 6).map(function (e) { return { tag: e.tagName, cls: ((e.className || "") + "").slice(0, 60), text: txt(e).slice(0, 60) }; });
    for (var ci = 0; ci < combos.length && ci < 4; ci++) {
      realClick(combos[ci]);
      await sleep(900);
    }
    out.panelAfterCombo = panel ? { html: (panel.outerHTML || "").slice(0, 9000) } : null;
    var opts = Array.prototype.slice.call(scope.querySelectorAll("li, label, button, a, [role=option], .SelectItem, .multiselect-option, .MultiSelectOption"))
      .filter(function (e) { var t = txt(e); return t.length > 0 && t.length < 40 && /^(EUR|€|Euro|USD|SEK|GBP|CHF)\b/.test(t); });
    out.currencyOptions = opts.slice(0, 12).map(function (e) { return { tag: e.tagName, cls: ((e.className || "") + "").slice(0, 50), text: txt(e).slice(0, 40), visible: vis(e) }; });
    var eur = opts.filter(function (e) { return /^EUR\b|^€\b|^Euro\b/.test(txt(e)); })[0];
    if (eur) {
      realClick(eur.querySelector ? (eur.querySelector("input") || eur) : eur);
      await sleep(2500);
      out.steps.push("clicked EUR: " + txt(eur).slice(0, 30));
    } else {
      out.steps.push("no EUR option in scope");
    }
  }
  out.after = snapshot();
  out.cookieAdded = out.after.cookieKeys.filter(function (k) { return out.before.cookieKeys.indexOf(k) < 0; });
  out.storageAdded = out.after.storageKeys.filter(function (k) { return out.before.storageKeys.indexOf(k) < 0; });
  out.storageChanged = out.after.storageKeys.filter(function (k) {
    try { return out.before.storageKeys.indexOf(k) >= 0 && localStorage.getItem(k) !== null; } catch (e) { return false; }
  }).slice(0, 20);
  out.net = (window.__uniworld_net || []).slice(netStart).map(function (r) {
    return { kind: r.kind, method: r.method, url: r.url.slice(0, 200), status: r.status, body: (r.body || "").slice(0, 400) };
  });
  return out;
}"##
}

#[cfg(debug_assertions)]
fn script_rates() -> &'static str {
    r#"async function (ID) {
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  var KEY = "__uniworld_rates_" + ID;
  var seen = null;
  try { seen = sessionStorage.getItem(KEY); } catch (e) {}
  if (!seen) {
    var had = null;
    try { had = localStorage.getItem("CurrencyRateRepository/rates"); localStorage.removeItem("CurrencyRateRepository/rates"); } catch (e) {}
    try { sessionStorage.setItem(KEY, "1"); } catch (e) {}
    location.reload();
    // Never resolve on this pass: the document is about to be replaced.
    await new Promise(function () {});
    return { reloading: true, hadKey: !!had };
  }
  await sleep(2500);
  var net = (window.__uniworld_net || []).filter(function (r) { return /currenc|rate|fx|exchange/i.test(r.url); });
  return {
    reloaded: true,
    rateRequests: net.map(function (r) { return { kind: r.kind, method: r.method, url: r.url.slice(0, 300), status: r.status, ct: r.ct, body: (r.body || "").slice(0, 300), head: (r.head || "").slice(0, 600) }; }),
    storedAfter: (function () { try { var v = localStorage.getItem("CurrencyRateRepository/rates"); return v ? v.slice(0, 200) : null; } catch (e) { return null; } })(),
    allRequests: (window.__uniworld_net || []).slice(-25).map(function (r) { return { method: r.method, url: r.url.slice(0, 160), status: r.status }; })
  };
}"#
}

#[cfg(debug_assertions)]
fn script_bp_api() -> &'static str {
    r#"async function (ID) {
  var API = "https://omnisearch.bachelorsportal.com/api/search/programmes";
  function base(filters) {
    return {
      filters: filters,
      resultOffset: 0,
      portalMap: { master: "https://www.mastersportal.com", bachelor: "https://www.bachelorsportal.com",
                   phd: "https://www.phdportal.com", short: "https://www.shortcoursesportal.com",
                   distance_learning: "https://www.distancelearningportal.com" }
    };
  }
  function call(filters) {
    var t0 = performance.now();
    return fetch(API, { method: "POST", headers: { accept: "application/json", "content-type": "application/json" },
                        body: JSON.stringify(base(filters)) })
      .then(function (r) { return r.text().then(function (t) { return { status: r.status, ms: Math.round(performance.now() - t0), bytes: t.length, text: t }; }); });
  }
  var fromPage = { href: location.href };
  var res = await call([{ type: "lv", isIndexable: true, values: ["bachelor"] },
                        { type: "ci", isIndexable: true, values: ["DE"] }]);
  var out = { api: API, status: res.status, ms: res.ms, bytes: res.bytes };
  try {
    var j = JSON.parse(res.text);
    out.total = j.totalResultsCount;
    out.pages = j.pagesCount;
    out.resultCount = (j.results || []).length;
    out.resultKeys = j.results && j.results[0] ? Object.keys(j.results[0]) : null;
    out.firstTuition = j.results && j.results[0] ? j.results[0].tuition : null;
    out.firstUrl = j.results && j.results[0] ? j.results[0].url : null;
    out.facetKeys = j.filtersFacets ? Object.keys(j.filtersFacets) : null;
    out.facetDi = j.filtersFacets ? j.filtersFacets.di : null;
    out.facetCi = j.filtersFacets && j.filtersFacets.ci ? Object.keys(j.filtersFacets.ci).slice(0, 12) : null;
    out.tuitionZero = (j.results || []).filter(function (r) { return r.tuition && r.tuition.amount === 0; }).length;
    out.tuitionCurrencies = (function () {
      var m = {}; (j.results || []).forEach(function (r) { if (r.tuition) m[r.tuition.currency] = (m[r.tuition.currency] || 0) + 1; }); return m;
    })();
  } catch (e) { out.parseError = String(e); out.head = res.text.slice(0, 400); }
  var res2 = await call([{ type: "di", isIndexable: true, values: ["24"] },
                         { type: "lv", isIndexable: true, values: ["bachelor"] },
                         { type: "ci", isIndexable: true, values: ["DE"] }]);
  try {
    var j2 = JSON.parse(res2.text);
    out.filtered = { status: res2.status, total: j2.totalResultsCount, firstTitle: j2.results && j2.results[0] ? j2.results[0].title : null, currencies: (function () {
      var m = {}; (j2.results || []).forEach(function (r) { if (r.tuition) m[r.tuition.currency] = (m[r.tuition.currency] || 0) + 1; }); return m; })() };
  } catch (e) { out.filteredError = String(e); }
  out.fromPage = fromPage;
  return out;
}"#
}

#[cfg(debug_assertions)]
fn script_daad_page() -> &'static str {
    r#"async function () {
  var body = document.body ? (document.body.innerText || "") : "";
  return { href: location.href, title: document.title, status: (function () { try { var n = performance.getEntriesByType("navigation")[0]; return n ? n.responseStatus : null; } catch (e) { return null; } })(),
           bodyHead: body.slice(0, 1200), cookie: document.cookie, bodyChars: body.length,
           net: (window.__uniworld_net || []).slice(-10) };
}"#
}

#[cfg(debug_assertions)]
fn script_daad_api() -> &'static str {
    r#"async function () {
  var api = "https://www2.daad.de/deutschland/studienangebote/international-programmes/api/solr/en/search.json?q=&limit=10&offset=0&degree%5B%5D=1";
  var out = { href: location.href, api: api, status: null, ct: null, ms: null, bytes: null, keys: null, numFound: null, head: null, error: null };
  try {
    var t0 = performance.now();
    var r = await fetch(api, { credentials: "include" });
    var text = await r.text();
    out.status = r.status; out.ct = r.headers.get("content-type"); out.bytes = text.length;
    out.ms = Math.round(performance.now() - t0);
    out.head = text.slice(0, 1500);
    try {
      var j = JSON.parse(text);
      out.keys = Object.keys(j).slice(0, 20);
      out.numFound = j.numFound != null ? j.numFound : (j.response && j.response.numFound) || null;
      out.firstDocKeys = (function () {
        var docs = j.docs || (j.response && j.response.docs) || j.results || [];
        return docs && docs[0] ? Object.keys(docs[0]).slice(0, 40) : null;
      })();
    } catch (e) { out.parseError = String(e); }
  } catch (e) { out.error = String(e); }
  out.net = (window.__uniworld_net || []).slice(-3);
  return out;
}"#
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancel_before_begin_flags_the_request() {
        let browser = HiddenBrowser::default();
        // The cancel can arrive while the `invoke` is still in flight.
        assert!(browser.cancel("early"));
        let flag = browser.begin("early");
        assert!(flag.load(Ordering::Relaxed));
        browser.end("early");
        // The tombstone is consumed once, so a later request with the same id starts clean.
        let next = browser.begin("early");
        assert!(!next.load(Ordering::Relaxed));
        browser.end("early");
    }

    #[test]
    fn cancel_of_a_live_request_flags_it() {
        let browser = HiddenBrowser::default();
        let flag = browser.begin("live");
        assert!(browser.cancel("live"));
        assert!(flag.load(Ordering::Relaxed));
        browser.end("live");
    }
}
