//! Shared outbound HTTP for the core.
//!
//! One `reqwest::Client` (rustls, HTTP/2 with ALPN, keep-alive, gzip + brotli) is created once and
//! managed by Tauri. Every adapter and the AI transport go through it, so connections to the same
//! host are reused and the per-host pacing table below is the single place that says how fast we
//! may hit a site.
//!
//! Two commands:
//! - `net_fetch` — request/response with a text body. The same `id` can be passed to `net_cancel`.
//! - `net_stream` — streams the response body through a Tauri `Channel` (used later by AI SSE).
//!
//! Outbound requests are https only. Errors are plain strings that are safe to show; nothing in
//! here panics on bad input.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::ipc::Channel;
use tauri::{State, Url};

/// Largest response `net_fetch` will buffer. Programme/search payloads are tens of KB; this only
/// exists so a hostile or wrong URL cannot exhaust memory.
const MAX_BODY_BYTES: usize = 8 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS: u64 = 30_000;
const MAX_TIMEOUT_MS: u64 = 120_000;
/// How often a waiting request checks its cancellation flag.
const CANCEL_POLL: Duration = Duration::from_millis(50);

/// Per-host minimum interval between the *starts* of two requests to that host.
///
/// Scraping hosts are paced; API hosts we do not crawl (currency rates, DAAD) default to 0.
#[derive(Debug, Clone)]
pub struct Pacing {
    rules: HashMap<String, Duration>,
    fallback: Duration,
}

impl Default for Pacing {
    fn default() -> Self {
        let mut rules = HashMap::new();
        // Bachelorsportal's own search API: the agreed 1 request/s for paging.
        rules.insert(
            "omnisearch.bachelorsportal.com".to_string(),
            Duration::from_millis(1_000),
        );
        // The Cloudflare-gated site we open in the webview / page helper: 1 per 2 s.
        rules.insert(
            "www.bachelorsportal.com".to_string(),
            Duration::from_millis(2_000),
        );
        Self { rules, fallback: Duration::ZERO }
    }
}

impl Pacing {
    /// Configurable in code and in tests; a missing host means "no pacing".
    #[allow(dead_code)] // public configuration seam; the default table is what the app uses
    pub fn with_rule(mut self, host: &str, interval: Duration) -> Self {
        self.rules.insert(host.to_ascii_lowercase(), interval);
        self
    }

    pub fn interval_for(&self, host: &str) -> Duration {
        self.rules
            .get(&host.to_ascii_lowercase())
            .copied()
            .unwrap_or(self.fallback)
    }
}

/// Shared client plus pacing bookkeeping. Managed by Tauri; also usable from unit tests.
pub struct NetState {
    client: reqwest::Client,
    pacing: Pacing,
    last_hit: Mutex<HashMap<String, Instant>>,
    cancels: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

impl Default for NetState {
    fn default() -> Self {
        Self::new(Pacing::default()).expect("the shared HTTP client is built from constants")
    }
}

impl NetState {
    pub fn new(pacing: Pacing) -> Result<Self, String> {
        let client = reqwest::Client::builder()
            // Redirects stay on https; a redirect to http is surfaced as the 3xx response.
            .redirect(reqwest::redirect::Policy::custom(|attempt| {
                if attempt.url().scheme() != "https" {
                    return attempt.stop();
                }
                if attempt.previous().len() >= 10 {
                    return attempt.error("too many redirects");
                }
                attempt.follow()
            }))
            .connect_timeout(Duration::from_secs(10))
            .pool_idle_timeout(Duration::from_secs(90))
            .tcp_keepalive(Duration::from_secs(60))
            .gzip(true)
            .brotli(true)
            .user_agent("UniWorld/1.0")
            .build()
            .map_err(|e| format!("http client: {e}"))?;
        Ok(Self {
            client,
            pacing,
            last_hit: Mutex::new(HashMap::new()),
            cancels: Mutex::new(HashMap::new()),
        })
    }

    fn register(&self, id: Option<&str>) -> Option<Arc<AtomicBool>> {
        let id = id?;
        let flag = Arc::new(AtomicBool::new(false));
        if let Ok(mut cancels) = self.cancels.lock() {
            cancels.insert(id.to_string(), flag.clone());
        }
        Some(flag)
    }

    fn unregister(&self, id: Option<&str>) {
        if let Some(id) = id {
            if let Ok(mut cancels) = self.cancels.lock() {
                cancels.remove(id);
            }
        }
    }

    /// Waits until this host may be hit again. Reserves the slot before returning, so concurrent
    /// callers for the same host do not all fire at once.
    async fn pace(&self, host: &str) {
        let gap = self.pacing.interval_for(host);
        if gap.is_zero() {
            return;
        }
        let wait = {
            let last = match self.last_hit.lock() {
                Ok(last) => last,
                Err(_) => return,
            };
            last.get(host).map(|t| gap.saturating_sub(t.elapsed()))
        };
        if let Some(wait) = wait {
            if !wait.is_zero() {
                tokio::time::sleep(wait).await;
            }
        }
        if let Ok(mut last) = self.last_hit.lock() {
            last.insert(host.to_string(), Instant::now());
        }
    }
}

#[derive(Debug, Clone)]
pub struct NetRequest {
    pub url: String,
    pub method: Option<String>,
    pub headers: HashMap<String, String>,
    pub body: Option<String>,
    pub timeout_ms: Option<u64>,
    /// Optional correlation id for `net_cancel`.
    pub id: Option<String>,
}

fn request_from_parts(
    url: String,
    method: Option<String>,
    headers: Option<HashMap<String, String>>,
    body: Option<String>,
    timeout_ms: Option<u64>,
    id: Option<String>,
) -> NetRequest {
    NetRequest { url, method, headers: headers.unwrap_or_default(), body, timeout_ms, id }
}

#[derive(Debug, Clone, Serialize)]
pub struct NetResponse {
    pub status: u16,
    pub url: String,
    pub text: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "event", rename_all = "camelCase")]
pub enum StreamEvent {
    Head { status: u16, url: String },
    Chunk { data: String },
    Done,
    #[serde(rename_all = "camelCase")]
    Error { message: String },
}

fn method_of(raw: Option<&str>) -> Result<reqwest::Method, String> {
    match raw.unwrap_or("GET").to_ascii_uppercase().as_str() {
        "GET" => Ok(reqwest::Method::GET),
        "POST" => Ok(reqwest::Method::POST),
        other => Err(format!("unsupported method: {other}")),
    }
}

fn timeout_of(ms: Option<u64>) -> Duration {
    let ms = ms.unwrap_or(DEFAULT_TIMEOUT_MS).clamp(1_000, MAX_TIMEOUT_MS);
    Duration::from_millis(ms)
}

/// Only https, no credentials embedded in the URL, and a real host.
fn checked_url(raw: &str) -> Result<Url, String> {
    let url = Url::parse(raw).map_err(|e| format!("bad url: {e}"))?;
    if url.scheme() != "https" {
        return Err("only https requests are allowed".to_string());
    }
    if url.host_str().unwrap_or("").is_empty() {
        return Err("url has no host".to_string());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("credentials in the url are not allowed".to_string());
    }
    Ok(url)
}

fn build(
    client: &reqwest::Client,
    req: &NetRequest,
) -> Result<reqwest::RequestBuilder, String> {
    let url = checked_url(&req.url)?;
    let method = method_of(req.method.as_deref())?;
    let mut builder = client
        .request(method, url)
        .timeout(timeout_of(req.timeout_ms));
    for (name, value) in &req.headers {
        builder = builder.header(name, value);
    }
    if let Some(body) = &req.body {
        builder = builder.body(body.clone());
    }
    Ok(builder)
}

/// Resolves when `flag` flips; never resolves otherwise.
async fn cancelled(flag: &AtomicBool) {
    while !flag.load(Ordering::Relaxed) {
        tokio::time::sleep(CANCEL_POLL).await;
    }
}

async fn body_bytes(mut response: reqwest::Response) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| format!("read: {e}"))? {
        if out.len() + chunk.len() > MAX_BODY_BYTES {
            return Err("response too large".to_string());
        }
        out.extend_from_slice(&chunk);
    }
    Ok(out)
}

#[tauri::command]
pub async fn net_fetch(
    state: State<'_, NetState>,
    url: String,
    method: Option<String>,
    headers: Option<HashMap<String, String>>,
    body: Option<String>,
    timeout_ms: Option<u64>,
    id: Option<String>,
) -> Result<NetResponse, String> {
    let req = request_from_parts(url, method, headers, body, timeout_ms, id);
    let url = checked_url(&req.url)?;
    let host = url.host_str().unwrap_or("").to_string();
    let cancel = state.register(req.id.as_deref());
    let result = async {
        state.pace(&host).await;
        let request = build(&state.client, &req)?.build().map_err(|e| format!("request: {e}"))?;
        let response = match &cancel {
            Some(flag) => {
                tokio::select! {
                    biased;
                    _ = cancelled(flag) => return Err("cancelled".to_string()),
                    r = state.client.execute(request) => r.map_err(|e| format!("request: {e}"))?,
                }
            }
            None => state.client.execute(request).await.map_err(|e| format!("request: {e}"))?,
        };
        let status = response.status().as_u16();
        let final_url = response.url().to_string();
        let bytes = match &cancel {
            Some(flag) => {
                tokio::select! {
                    biased;
                    _ = cancelled(flag) => return Err("cancelled".to_string()),
                    b = body_bytes(response) => b?,
                }
            }
            None => body_bytes(response).await?,
        };
        Ok(NetResponse { status, url: final_url, text: String::from_utf8_lossy(&bytes).into_owned() })
    }
    .await;
    state.unregister(req.id.as_deref());
    result
}

/// Turns arbitrary byte chunks into valid UTF-8 strings, holding back an incomplete multibyte
/// sequence until its remaining bytes arrive. SSE payloads are UTF-8; this guarantees the JS side
/// never sees a replacement character at a chunk boundary.
struct Utf8Chunker {
    pending: Vec<u8>,
}

impl Utf8Chunker {
    fn new() -> Self {
        Self { pending: Vec::new() }
    }

    fn push(&mut self, chunk: &[u8]) -> String {
        self.pending.extend_from_slice(chunk);
        match std::str::from_utf8(&self.pending) {
            Ok(text) => {
                let out = text.to_string();
                self.pending.clear();
                out
            }
            Err(err) => {
                let valid = err.valid_up_to();
                let out = String::from_utf8_lossy(&self.pending[..valid]).into_owned();
                self.pending.drain(..valid);
                out
            }
        }
    }

    fn finish(&mut self) -> String {
        let out = String::from_utf8_lossy(&self.pending).into_owned();
        self.pending.clear();
        out
    }
}

#[tauri::command]
pub async fn net_stream(
    state: State<'_, NetState>,
    url: String,
    method: Option<String>,
    headers: Option<HashMap<String, String>>,
    body: Option<String>,
    timeout_ms: Option<u64>,
    id: Option<String>,
    channel: Channel<StreamEvent>,
) -> Result<(), String> {
    let req = request_from_parts(url, method, headers, body, timeout_ms, id);
    let url = checked_url(&req.url)?;
    let host = url.host_str().unwrap_or("").to_string();
    let cancel = state.register(req.id.as_deref());
    let outcome = async {
        state.pace(&host).await;
        let request = build(&state.client, &req)?.build().map_err(|e| format!("request: {e}"))?;
        let mut response = match &cancel {
            Some(flag) => {
                tokio::select! {
                    biased;
                    _ = cancelled(flag) => return Err("cancelled".to_string()),
                    r = state.client.execute(request) => r.map_err(|e| format!("request: {e}"))?,
                }
            }
            None => state.client.execute(request).await.map_err(|e| format!("request: {e}"))?,
        };
        let _ = channel.send(StreamEvent::Head {
            status: response.status().as_u16(),
            url: response.url().to_string(),
        });
        let mut chunker = Utf8Chunker::new();
        loop {
            let next = match &cancel {
                Some(flag) => {
                    tokio::select! {
                        biased;
                        _ = cancelled(flag) => return Err("cancelled".to_string()),
                        c = response.chunk() => c.map_err(|e| format!("read: {e}"))?,
                    }
                }
                None => response.chunk().await.map_err(|e| format!("read: {e}"))?,
            };
            match next {
                Some(bytes) => {
                    let text = chunker.push(&bytes);
                    if !text.is_empty() {
                        let _ = channel.send(StreamEvent::Chunk { data: text });
                    }
                }
                None => break,
            }
        }
        let tail = chunker.finish();
        if !tail.is_empty() {
            let _ = channel.send(StreamEvent::Chunk { data: tail });
        }
        let _ = channel.send(StreamEvent::Done);
        Ok(())
    }
    .await;
    state.unregister(req.id.as_deref());
    if let Err(message) = &outcome {
        let _ = channel.send(StreamEvent::Error { message: message.clone() });
    }
    outcome
}

#[tauri::command]
pub fn net_cancel(state: State<'_, NetState>, id: String) -> bool {
    match state.cancels.lock() {
        Ok(cancels) => match cancels.get(&id) {
            Some(flag) => {
                flag.store(true, Ordering::Relaxed);
                true
            }
            None => false,
        },
        Err(_) => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn https_only() {
        assert!(checked_url("http://example.com").is_err());
        assert!(checked_url("ftp://example.com").is_err());
        assert!(checked_url("https://user:pw@example.com").is_err());
        assert!(checked_url("https://example.com/a").is_ok());
    }

    #[test]
    fn methods_are_restricted() {
        assert_eq!(method_of(None).unwrap(), reqwest::Method::GET);
        assert_eq!(method_of(Some("post")).unwrap(), reqwest::Method::POST);
        assert!(method_of(Some("DELETE")).is_err());
    }

    #[test]
    fn timeout_is_clamped() {
        assert_eq!(timeout_of(None), Duration::from_millis(DEFAULT_TIMEOUT_MS));
        assert_eq!(timeout_of(Some(0)), Duration::from_millis(1_000));
        assert_eq!(timeout_of(Some(999_999)), Duration::from_millis(MAX_TIMEOUT_MS));
    }

    #[test]
    fn pacing_table() {
        let pacing = Pacing::default()
            .with_rule("example.com", Duration::from_millis(250));
        assert_eq!(
            pacing.interval_for("omnisearch.bachelorsportal.com"),
            Duration::from_millis(1_000)
        );
        assert_eq!(pacing.interval_for("WWW.BACHELORSPORTAL.COM"), Duration::from_millis(2_000));
        assert_eq!(pacing.interval_for("example.com"), Duration::from_millis(250));
        assert_eq!(pacing.interval_for("other.example"), Duration::ZERO);
    }

    #[test]
    fn utf8_chunker_holds_back_partial_sequences() {
        let mut chunker = Utf8Chunker::new();
        let bytes = "héllo".as_bytes();
        assert_eq!(chunker.push(&bytes[..1]), "h");
        assert_eq!(chunker.push(&bytes[1..2]), ""); // first byte of é
        assert_eq!(chunker.push(&bytes[2..]), "éllo");
        assert_eq!(chunker.finish(), "");
    }

    #[test]
    fn utf8_chunker_holds_an_invalid_tail_until_finish() {
        let mut chunker = Utf8Chunker::new();
        // A lone 0xff may be the first byte of a sequence; hold it until the stream ends.
        assert_eq!(chunker.push(&[0xff]), "");
        assert_eq!(chunker.finish(), "\u{fffd}");
        assert_eq!(chunker.finish(), "");
    }
}
