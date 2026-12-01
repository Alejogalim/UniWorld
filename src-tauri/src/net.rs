//! Shared outbound HTTP for the core.
//!
//! One `reqwest::Client` (rustls, HTTP/2 with ALPN, keep-alive, gzip + brotli) is created once and
//! managed by Tauri. Every adapter and the AI transport go through it, so connections to the same
//! host are reused and the per-host pacing table below is the single place that says how fast we
//! may hit a site.
//!
//! Two commands:
//! - `net_fetch` — request/response with a text body. The same `id` can be passed to `net_cancel`.
//! - `net_stream` — streams the response body through a Tauri `Channel` (the AI SSE transport).
//!
//! Outbound requests are https only. Errors are plain strings that are safe to show; nothing in
//! here panics on bad input.

use std::collections::{HashMap, HashSet};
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
/// Bound on cancels that arrive before their request is registered; see `net_cancel`.
const MAX_EARLY_CANCELS: usize = 256;

/// Per-host minimum interval between the *starts* of two requests to that host.
///
/// Scraping hosts are paced hard (1-2 s). The national programme APIs (Parcoursup, CRICOS,
/// Studyinfo, DAAD, Discover Uni) are paced lightly: they are paged up to five times per search,
/// so 250 ms between request starts keeps a whole search under ~1.5 s of pacing while staying
/// polite. Hosts we call once (currency rates) are not listed and get the zero default.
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
        // National programme APIs (W2.B2). Each search pages at most five times, so 250 ms between
        // request starts adds at most a second and keeps us well inside these services' tolerance.
        // Parcoursup cartographie, Opendatasoft v2.1 (French Ministry of Higher Education).
        rules.insert(
            "data.education.gouv.fr".to_string(),
            Duration::from_millis(250),
        );
        // CRICOS register through the data.gov.au CKAN datastore SQL endpoint.
        rules.insert("data.gov.au".to_string(), Duration::from_millis(250));
        // College Scorecard (U.S. Department of Education) through api.data.gov; a search pages at
        // most six times and the key's limit is 1,000 requests/hour.
        rules.insert("api.data.gov".to_string(), Duration::from_millis(250));
        // Studyinfo / Opintopolku Konfo search (Finnish National Agency for Education).
        rules.insert("opintopolku.fi".to_string(), Duration::from_millis(250));
        // DAAD International Programmes search.
        rules.insert("www2.daad.de".to_string(), Duration::from_millis(250));
        // Discover Uni search (Office for Students).
        rules.insert(
            "search-api-v2-prod-hxhpghhdg3dqdhft.uksouth-01.azurewebsites.net".to_string(),
            Duration::from_millis(250),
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
    /// Cancels that arrived while their `invoke` was still in flight; consumed by `register`.
    early_cancels: Mutex<HashSet<String>>,
}

impl Default for NetState {
    fn default() -> Self {
        Self::new(Pacing::default()).expect("the shared HTTP client is built from constants")
    }
}

impl NetState {
    pub fn new(pacing: Pacing) -> Result<Self, String> {
        let client = reqwest::Client::builder()
            // Redirects stay on https and on the public internet; a redirect to http or to a
            // loopback/private address is surfaced as the 3xx response instead of being followed.
            .redirect(reqwest::redirect::Policy::custom(|attempt| {
                if attempt.url().scheme() != "https" {
                    return attempt.stop();
                }
                if attempt.url().host_str().map(blocked_host).unwrap_or(true) {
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
            early_cancels: Mutex::new(HashSet::new()),
        })
    }

    fn register(&self, id: Option<&str>) -> Option<Arc<AtomicBool>> {
        let id = id?;
        // A cancel that beat the IPC message here starts the request already cancelled.
        let cancelled_early = match self.early_cancels.lock() {
            Ok(mut early) => early.remove(id),
            Err(_) => false,
        };
        let flag = Arc::new(AtomicBool::new(cancelled_early));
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

    /// Waits until this host may be hit again. The slot is reserved under the lock *before*
    /// sleeping, so concurrent callers for one host get consecutive slots instead of all waking
    /// at the same instant.
    async fn pace(&self, host: &str) {
        let gap = self.pacing.interval_for(host);
        if gap.is_zero() {
            return;
        }
        let wait = match self.last_hit.lock() {
            Ok(mut last) => reserve(&mut last, host, gap, Instant::now()),
            Err(_) => return,
        };
        if let Some(wait) = wait {
            tokio::time::sleep(wait).await;
        }
    }
}

/// Reserves the next start slot for `host` and returns how long the caller must wait for it.
///
/// Called with `last_hit` locked: the reservation is `max(now, previous + gap)`, so N concurrent
/// callers are spaced `gap` apart even though none of them holds the lock while sleeping.
fn reserve(
    last: &mut HashMap<String, Instant>,
    host: &str,
    gap: Duration,
    now: Instant,
) -> Option<Duration> {
    let target = match last.get(host) {
        Some(previous) => (*previous + gap).max(now),
        None => now,
    };
    last.insert(host.to_string(), target);
    if target > now {
        Some(target - now)
    } else {
        None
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

/// A streamed response has no total cap unless the caller asks for one: an AI answer can take
/// minutes, and the JS side ends a dead stream with its own idle watchdog. The clamp matches
/// `net_fetch`, so an explicit value still bounds the request.
fn stream_timeout_of(ms: Option<u64>) -> Option<Duration> {
    ms.map(|ms| Duration::from_millis(ms.clamp(1_000, MAX_TIMEOUT_MS)))
}

/// Hosts `net_*` will never contact: the loopback interface, private/link-local ranges and the
/// local hostnames. `net_fetch` is reachable from the app webview, so it must not become a way to
/// reach a service on the user's machine. (A public name that resolves to a private address is
/// still possible; that needs a custom DNS resolver, which this app does not have.)
pub(crate) fn blocked_host(host: &str) -> bool {
    let lower = host.trim_end_matches('.').to_ascii_lowercase();
    // `Url::host_str` keeps the brackets around an IPv6 literal.
    let host = lower
        .strip_prefix('[')
        .and_then(|h| h.strip_suffix(']'))
        .unwrap_or(&lower);
    if host.is_empty() {
        return true;
    }
    if host == "localhost" || host.ends_with(".localhost") {
        return true;
    }
    if host.parse::<std::net::Ipv4Addr>().map(blocked_ipv4).unwrap_or(false) {
        return true;
    }
    if host.parse::<std::net::Ipv6Addr>().map(blocked_ipv6).unwrap_or(false) {
        return true;
    }
    false
}

fn blocked_ipv4(ip: std::net::Ipv4Addr) -> bool {
    let o = ip.octets();
    ip.is_loopback()
        || ip.is_private()
        || ip.is_link_local()
        || ip.is_unspecified()
        || ip.is_broadcast()
        || ip.is_documentation()
        || o[0] == 0
        || (o[0] == 100 && (64..128).contains(&o[1])) // carrier-grade NAT 100.64.0.0/10
}

fn blocked_ipv6(ip: std::net::Ipv6Addr) -> bool {
    let o = ip.octets();
    ip.is_loopback()
        || ip.is_unspecified()
        || ip.is_multicast()
        || (o[0] & 0xfe) == 0xfc // unique local fc00::/7
        || (o[0] == 0xfe && (o[1] & 0xc0) == 0x80) // link local fe80::/10
        || ip.to_ipv4_mapped().map(blocked_ipv4).unwrap_or(false)
}

/// Only https, no credentials embedded in the URL, a real host, and no local/private address.
fn checked_url(raw: &str) -> Result<Url, String> {
    let url = Url::parse(raw).map_err(|e| format!("bad url: {e}"))?;
    if url.scheme() != "https" {
        return Err("only https requests are allowed".to_string());
    }
    let host = url.host_str().unwrap_or("");
    if host.is_empty() {
        return Err("url has no host".to_string());
    }
    if blocked_host(host) {
        return Err("local and private addresses are not allowed".to_string());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("credentials in the url are not allowed".to_string());
    }
    Ok(url)
}

fn build(
    client: &reqwest::Client,
    req: &NetRequest,
    timeout: Option<Duration>,
) -> Result<reqwest::RequestBuilder, String> {
    let url = checked_url(&req.url)?;
    let method = method_of(req.method.as_deref())?;
    let mut builder = client.request(method, url);
    if let Some(timeout) = timeout {
        builder = builder.timeout(timeout);
    }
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
        let request = build(&state.client, &req, Some(timeout_of(req.timeout_ms)))?
            .build()
            .map_err(|e| format!("request: {e}"))?;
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
        let mut out = String::new();
        loop {
            // Taken out of `self` so the borrow of the buffer and the re-assignment can coexist.
            let pending = std::mem::take(&mut self.pending);
            match std::str::from_utf8(&pending) {
                Ok(text) => {
                    out.push_str(text);
                    break;
                }
                Err(err) => {
                    let valid = err.valid_up_to();
                    match err.error_len() {
                        // A complete but invalid sequence (not a chunk boundary): replace it and
                        // keep going, so malformed input cannot stall the stream or grow forever.
                        Some(invalid) => {
                            out.push_str(&String::from_utf8_lossy(&pending[..valid + invalid]));
                            self.pending = pending[valid + invalid..].to_vec();
                        }
                        // An incomplete sequence at the end: hold it for the next chunk.
                        None => {
                            out.push_str(&String::from_utf8_lossy(&pending[..valid]));
                            self.pending = pending[valid..].to_vec();
                            break;
                        }
                    }
                }
            }
        }
        out
    }

    fn finish(&mut self) -> String {
        let out = String::from_utf8_lossy(&self.pending).into_owned();
        self.pending.clear();
        out
    }
}

/// The streaming loop shared by `net_stream` and its tests: execute the request, emit the head,
/// forward the body chunk by chunk (UTF-8 boundaries respected) and finish with `Done`. A 4xx/5xx
/// is not an error here: the status goes out on the head and the provider's error body follows as
/// chunks, which is what the SSE reader needs to build a readable failure.
async fn stream_events(
    client: &reqwest::Client,
    request: reqwest::Request,
    cancel: Option<Arc<AtomicBool>>,
    send: &(dyn Fn(StreamEvent) + Send + Sync),
) -> Result<(), String> {
    let mut response = match &cancel {
        Some(flag) => {
            tokio::select! {
                biased;
                _ = cancelled(flag) => return Err("cancelled".to_string()),
                r = client.execute(request) => r.map_err(|e| format!("request: {e}"))?,
            }
        }
        None => client.execute(request).await.map_err(|e| format!("request: {e}"))?,
    };
    send(StreamEvent::Head {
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
                    send(StreamEvent::Chunk { data: text });
                }
            }
            None => break,
        }
    }
    let tail = chunker.finish();
    if !tail.is_empty() {
        send(StreamEvent::Chunk { data: tail });
    }
    send(StreamEvent::Done);
    Ok(())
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
        let request = build(&state.client, &req, stream_timeout_of(req.timeout_ms))?
            .build()
            .map_err(|e| format!("request: {e}"))?;
        stream_events(&state.client, request, cancel.clone(), &|event| {
            let _ = channel.send(event);
        })
        .await
    }
    .await;
    state.unregister(req.id.as_deref());
    if let Err(message) = &outcome {
        let _ = channel.send(StreamEvent::Error { message: message.clone() });
    }
    outcome
}

/// Stops the request with this `id`. The flag is also recorded when no request is registered yet
/// — the `invoke` carrying it may still be in flight — so a cancel issued right after the call is
/// never a no-op. Returns true when a live request was flagged or the cancel was recorded.
fn cancel(state: &NetState, id: &str) -> bool {
    let flagged = match state.cancels.lock() {
        Ok(cancels) => match cancels.get(id) {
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
    match state.early_cancels.lock() {
        Ok(mut early) => {
            if early.len() >= MAX_EARLY_CANCELS {
                early.clear();
            }
            early.insert(id.to_string());
            true
        }
        Err(_) => false,
    }
}

#[tauri::command]
pub fn net_cancel(state: State<'_, NetState>, id: String) -> bool {
    cancel(&state, &id)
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
    fn local_and_private_hosts_are_refused() {
        for url in [
            "https://localhost/api",
            "https://foo.localhost/api",
            "https://127.0.0.1/api",
            "https://10.1.2.3/api",
            "https://192.168.0.1/api",
            "https://172.16.5.4/api",
            "https://169.254.1.1/api",
            "https://0.0.0.0/api",
            "https://100.64.0.1/api",
            "https://[::1]/api",
            "https://[fd00::1]/api",
            "https://[fe80::1]/api",
            "https://[::ffff:127.0.0.1]/api",
        ] {
            assert!(checked_url(url).is_err(), "{url} must be refused");
        }
        for host in ["omnisearch.bachelorsportal.com", "currency.prtl.co", "8.8.8.8"] {
            assert!(!blocked_host(host), "{host} must be allowed");
        }
    }

    #[test]
    fn one_slot_per_host_even_with_concurrent_callers() {
        let gap = Duration::from_millis(1_000);
        let t0 = Instant::now();
        let mut last = HashMap::new();
        // Sequential: the first caller goes now, the second waits one full gap.
        assert_eq!(reserve(&mut last, "h", gap, t0), None);
        assert_eq!(reserve(&mut last, "h", gap, t0), Some(gap));
        // A caller arriving while the queued slot is still one gap away waits for that slot.
        assert_eq!(reserve(&mut last, "h", gap, t0 + gap / 2), Some(gap + gap / 2));
        // After an idle period shorter than the accumulated queue, it still waits.
        assert_eq!(reserve(&mut last, "h", gap, t0 + gap * 2), Some(gap));
        // A host that has been idle for longer than the gap is not delayed.
        assert_eq!(reserve(&mut last, "h", gap, t0 + gap * 10), None);
        // Other hosts have their own slot.
        assert_eq!(reserve(&mut last, "other", gap, t0), None);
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
    fn a_stream_has_no_total_timeout_unless_asked() {
        assert_eq!(stream_timeout_of(None), None);
        assert_eq!(stream_timeout_of(Some(0)), Some(Duration::from_millis(1_000)));
        assert_eq!(stream_timeout_of(Some(999_999)), Some(Duration::from_millis(MAX_TIMEOUT_MS)));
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
        // National programme APIs (W2.B2) are paced lightly, uniformly.
        for host in [
            "data.education.gouv.fr",
            "data.gov.au",
            "api.data.gov",
            "opintopolku.fi",
            "www2.daad.de",
            "search-api-v2-prod-hxhpghhdg3dqdhft.uksouth-01.azurewebsites.net",
        ] {
            assert_eq!(pacing.interval_for(host), Duration::from_millis(250), "{host}");
        }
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
    fn utf8_chunker_replaces_a_lone_invalid_byte_immediately() {
        let mut chunker = Utf8Chunker::new();
        // 0xff can never start a UTF-8 sequence, so it is replaced at once, not held.
        assert_eq!(chunker.push(&[0xff]), "\u{fffd}");
        assert_eq!(chunker.finish(), "");
    }

    #[test]
    fn utf8_chunker_replaces_invalid_bytes_instead_of_stalling() {
        let mut chunker = Utf8Chunker::new();
        // 0xff is never a valid UTF-8 lead byte, so it must be replaced immediately and the rest
        // of the chunk emitted; the old code held the whole chunk back.
        assert_eq!(chunker.push(&[0xff, b'a', b'b']), "\u{fffd}ab");
        assert!(chunker.pending.is_empty());
    }

    /// A one-shot HTTP/1.1 server on the loopback interface, returning its URL. The stream tests
    /// drive `stream_events` directly, so the URL policy (`checked_url`, which refuses loopback by
    /// design) is not in the path: they cover the wire handling — chunk framing, UTF-8 boundaries,
    /// cancellation and a provider error body.
    fn serve_once(respond: impl FnOnce(&mut std::net::TcpStream) + Send + 'static) -> String {
        use std::io::{Read, Write};
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").expect("bind a loopback port");
        let port = listener.local_addr().expect("local addr").port();
        std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                // Drain the request head; these tests send no body worth parsing.
                let mut head = Vec::new();
                let mut byte = [0u8; 1];
                while !head.ends_with(b"\r\n\r\n") {
                    match stream.read(&mut byte) {
                        Ok(0) | Err(_) => break,
                        Ok(_) => head.push(byte[0]),
                    }
                }
                let _ = respond(&mut stream);
                let _ = stream.flush();
            }
        });
        format!("http://127.0.0.1:{port}/stream")
    }

    fn send_head(stream: &mut std::net::TcpStream, status: &str, extra: &str) {
        use std::io::Write;
        write!(stream, "HTTP/1.1 {status}\r\nconnection: close\r\n{extra}\r\n").expect("head");
        stream.flush().expect("flush head");
    }

    fn send_chunk(stream: &mut std::net::TcpStream, data: &[u8]) {
        use std::io::Write;
        write!(stream, "{:x}\r\n", data.len()).expect("chunk size");
        stream.write_all(data).expect("chunk");
        stream.write_all(b"\r\n").expect("chunk end");
        stream.flush().expect("flush chunk");
    }

    fn collect(events: &Arc<Mutex<Vec<StreamEvent>>>) -> Vec<StreamEvent> {
        std::mem::take(&mut *events.lock().expect("events"))
    }

    #[tokio::test]
    async fn stream_forwards_chunks_and_holds_utf8_boundaries() {
        let url = serve_once(|stream| {
            send_head(
                stream,
                "200 OK",
                "content-type: text/event-stream\r\ntransfer-encoding: chunked\r\n",
            );
            send_chunk(stream, b"data: {\"delta\":\"h");
            // `é` split across two TCP chunks: the reader must hold the lead byte, not replace it.
            send_chunk(stream, &[0xc3]);
            send_chunk(stream, &[0xa9, b'"', b'}', b'\n', b'\n']);
            send_chunk(stream, b"data: [DONE]\n\n");
            use std::io::Write;
            stream.write_all(b"0\r\n\r\n").expect("last chunk");
        });

        let state = NetState::new(Pacing::default()).expect("state");
        let request = state.client.get(&url).build().expect("request");
        let events = Arc::new(Mutex::new(Vec::new()));
        let sink = events.clone();
        stream_events(&state.client, request, None, &move |event| {
            sink.lock().expect("events").push(event)
        })
        .await
        .expect("stream completes");

        let events = collect(&events);
        let heads: Vec<_> = events.iter().filter(|e| matches!(e, StreamEvent::Head { .. })).collect();
        assert_eq!(heads.len(), 1, "exactly one head");
        assert!(
            matches!(heads[0], StreamEvent::Head { status: 200, .. }),
            "the provider status goes out on the head"
        );
        assert!(matches!(events.last(), Some(StreamEvent::Done)), "stream ends with Done");
        let text: String = events
            .iter()
            .filter_map(|event| match event {
                StreamEvent::Chunk { data } => Some(data.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(text, "data: {\"delta\":\"hé\"}\n\ndata: [DONE]\n\n");
        assert!(!text.contains('\u{fffd}'), "no replacement character at a chunk boundary");
    }

    #[tokio::test]
    async fn cancel_mid_stream_stops_the_read() {
        let url = serve_once(|stream| {
            use std::io::Write;
            // Only the first event arrives; the rest would come seconds later.
            send_head(stream, "200 OK", "content-type: text/event-stream\r\ncontent-length: 100000\r\n");
            stream.write_all(b"data: first\n\n").expect("first event");
            stream.flush().expect("flush first event");
            std::thread::sleep(Duration::from_secs(5));
            let _ = stream.write_all(b"data: never\n\n");
        });

        let state = NetState::new(Pacing::default()).expect("state");
        let request = state.client.get(&url).build().expect("request");
        let events = Arc::new(Mutex::new(Vec::new()));
        let flag = Arc::new(AtomicBool::new(false));
        let sink = events.clone();
        let cancel_on_first_chunk = flag.clone();
        let outcome = stream_events(&state.client, request, Some(flag), &move |event| {
            if matches!(event, StreamEvent::Chunk { .. }) {
                cancel_on_first_chunk.store(true, Ordering::Relaxed);
            }
            sink.lock().expect("events").push(event)
        })
        .await;

        assert_eq!(outcome.unwrap_err(), "cancelled", "the read stops when the flag flips");
        let events = collect(&events);
        assert!(
            events
                .iter()
                .any(|event| matches!(event, StreamEvent::Chunk { data } if data == "data: first\n\n")),
            "what arrived before the cancel is still delivered"
        );
        assert!(
            !events.iter().any(|event| matches!(event, StreamEvent::Done)),
            "a cancelled stream is not reported as done"
        );
    }

    #[tokio::test]
    async fn a_provider_error_body_is_streamed_after_its_status() {
        const BODY: &str = "{\"error\":{\"message\":\"rate limited\"}}";
        let url = serve_once(|stream| {
            use std::io::Write;
            send_head(
                stream,
                "429 Too Many Requests",
                &format!("content-type: application/json\r\ncontent-length: {}\r\n", BODY.len()),
            );
            stream.write_all(BODY.as_bytes()).expect("error body");
        });

        let state = NetState::new(Pacing::default()).expect("state");
        let request = state.client.get(&url).build().expect("request");
        let events = Arc::new(Mutex::new(Vec::new()));
        let sink = events.clone();
        stream_events(&state.client, request, None, &move |event| {
            sink.lock().expect("events").push(event)
        })
        .await
        .expect("a non-2xx is delivered, not raised");

        let events = collect(&events);
        assert!(
            matches!(events.first(), Some(StreamEvent::Head { status: 429, .. })),
            "the SSE reader needs the provider status to build its error"
        );
        let text: String = events
            .iter()
            .filter_map(|event| match event {
                StreamEvent::Chunk { data } => Some(data.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(text, BODY, "the error body follows the head as ordinary chunks");
        assert!(matches!(events.last(), Some(StreamEvent::Done)));
        assert!(
            !events.iter().any(|event| matches!(event, StreamEvent::Error { .. })),
            "no synthetic error: the body is the error"
        );
    }

    #[test]
    fn cancel_before_the_request_registers_still_stops_it() {
        let state = NetState::new(Pacing::default()).unwrap();
        assert!(cancel(&state, "early"));
        let flag = state.register(Some("early")).unwrap();
        assert!(flag.load(Ordering::Relaxed), "a pre-registration cancel must flag the request");
        // The tombstone is consumed once: a later request reusing the id starts clean.
        let next = state.register(Some("early")).unwrap();
        assert!(!next.load(Ordering::Relaxed));

        let live = state.register(Some("live")).unwrap();
        assert!(cancel(&state, "live"));
        assert!(live.load(Ordering::Relaxed));
        state.unregister(Some("live"));
        state.unregister(Some("early"));
    }
}
