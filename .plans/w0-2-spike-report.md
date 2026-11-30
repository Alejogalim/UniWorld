# W0.2 — Bachelorsportal webview spike (decision gate)

Status: **done, measured on Linux**. Date 2026-11-30. Machine: Linux 7.2.15-4-omarchy,
x86_64, X11 `:0` with a window manager, Tauri 2.12.7, wry 0.57.3 / WebKitGTK.
Raw evidence: `.plans/w0-2-spike-data.json`. Code: `src-tauri/src/webview_fetch.rs`.

## Verdict

**RECOMMENDATION (1): live filtering per search — and it turns out we do not need the
webview for listings at all.**

The listing HTML is Cloudflare-gated, but the site's own search backend is a plain JSON
API on a separate host that answers ordinary HTTP requests:

```
POST https://omnisearch.bachelorsportal.com/api/search/programmes
     accept: application/json, content-type: application/json
     {"filters":[{"type":"di","isIndexable":true,"values":["24"]},
                 {"type":"lv","isIndexable":true,"values":["bachelor"]},
                 {"type":"ci","isIndexable":true,"values":["DE"]}],
      "resultOffset":0,
      "portalMap":{...}}
```

Verified with `curl` — no cookies, no clearance cookie, no UA tricks: **200, 41,615 bytes,
`application/json`**, 20 rows per page, `resultOffset` paging, `totalResultsCount`,
`pagesCount`, and `filtersFacets` keyed by filter type (`di` discipline, `ci` country,
`lv` level, `dg` degree, `dur` duration months, `at` attendance, `de` full/part-time,
`rg` region, `sps`, `ae`, `ef`). Each row already carries every field the Finder needs:

```json
{"id":"491799","url":".../studies/491799/software-engineering.html","title":"Software Engineering",
 "summary":"...","reviewRating":{"rating":3,"amount":1},
 "organisationName":"Munich University of Digital Technologies and Applied Sciences (MUDT)",
 "organisationId":24425,"locations":["München, Germany"],
 "tuition":{"amount":10493.1744,"discountedAmount":0,"period":"year","currency":"USD"},
 "duration":"3½ years","isFeatured":false,
 "standardFacts":[{"value":"B.Eng.","items":["B.Eng."]},{"value":"Full-time"},{"value":"On-campus"}]}
```

So: no local 30-day index is needed for search; webview is needed only where HTML pages are
gated — **programme detail pages** and **sitemaps**. Keep the hidden-window fetcher for those
(it works: 0.7–1.2 s per page, Cloudflare passed).

Filters are also URL-encodable on the site (`/search/bachelor/<discipline-slug>/<country>`,
`?page=2`) — the earlier "filters are not URL-encodable" note is wrong in the direction that
matters: the facet click produced a canonical URL *and* the JSON request above.

## What the spike built

`src-tauri/src/webview_fetch.rs`:

- `HiddenBrowser`: one reusable `WebviewWindow` labelled `webfetch`, created `visible(false)`
  (or mapped offscreen, see below), 1280×900, `skip_taskbar`, with an `initialization_script`
  that hooks `fetch`, `XMLHttpRequest.open/send`, `history.pushState/replaceState` and
  `error`/`unhandledrejection` into `window.__uniworld_net` / `__uniworld_nav` /
  `__uniworld_errors` (captures URLs, methods, request bodies, response heads).
- `HiddenBrowser::fetch(url, extract, force_navigate) -> FetchOutcome`: serialises requests on
  one window, paces navigations to **≥ 1 per host per 2 s**, navigates (initial
  `WebviewUrl::External` loads do not commit reliably, so it navigates explicitly), then polls a
  boot script until the document is `complete`, is not a Cloudflare interstitial, and matches the
  requested origin+path (so a reused window never extracts the previous page). Ready timeout
  30 s per document, 60 s hard ceiling, 400 ms poll.
- Data return uses `Webview::eval_with_callback` (wry → `webkit_web_view_run_javascript` on
  Linux, `ExecuteScriptWithResult` on Windows). The extraction script is an expression that
  evaluates to a (possibly `async`) function; its resolved value is serialised to JSON and read
  back. **No Tauri command, no capability, no IPC from the remote page.**
- `UNIWORLD_SPIKE=<full|probe|1>` runs the scenario set at startup (config windows are cleared so
  no dev-server window appears), writes `.plans/w0-2-spike-last-run.json` and exits 0.
  Knobs: `UNIWORLD_SPIKE_ONLY=a,c`, `UNIWORLD_SPIKE_VISIBLE=1`, `UNIWORLD_SPIKE_READY_MS`,
  `UNIWORLD_SPIKE_HARD_S`, `UNIWORLD_SPIKE_UA`, `UNIWORLD_SPIKE_OUT`, `UNIWORLD_SPIKE_VERBOSE=1`.

## Scenario results (real numbers)

All times in ms. `total` = measured wall time of the whole fetch call, including the 2 s/host
pacing when the previous request to that host was recent; `ready` = page's
`performance.now()` at extraction; `dcl`/`load` = in-page navigation timing.

Run A — fully hidden window (`visible(false)`), all scenarios, one process:

| # | scenario | result | ready | total | in-page dcl / load |
|---|---|---|---|---|---|
| 0 | `smoke` = `/robots.txt` (cold: creates the window) | **pass** | 406 | 1182 | – |
| a | listing `/search/bachelor/germany` | **pass** | 1144 | 2062 | 319 / 1080 |
| b | page 2 `/search/bachelor/germany?page=2` | **pass** | 926 | 1976 | – |
| e | sitemap (3 fetches in-page) | **pass** | 712 | 2438 | – |
| d | programme `/studies/12950/criminology.html` | **pass** | 667 | 1168 | 151 / 621 |
| d2 | currency switcher on the programme page | pass (negative result) | 2002 | 6000 | – |
| h | FX-rates endpoint discovery (drop cache + reload) | **pass** | 1367 | 4860 | – |
| g | BP JSON search API from page context | **pass** | 4169 | 805 | – |
| f | DAAD page | **pass** | 401 | 805 | – |
| f2 | DAAD JSON API from page context | **pass** | 2001 | 1600 | – |

Run B — mapped but offscreen window (`visible(true)` at `(-24000,-24000)`, `skip_taskbar`),
`UNIWORLD_SPIKE_ONLY=c`: **c) filters: 1730 / 4152**. (The data file records no mapped-window
listing measurement — an earlier draft listed `a) 1470 / 2132` here; that run is not in
`.plans/w0-2-spike-data.json`.)
Run C — hidden window, filter scenario: **hard timeout 40,162 ms** (`error: "hard timeout"`).

Cloudflare: **passed on every BP page in every run** with the WebKitGTK default user agent and
no cookies supplied by us; the first navigation of a process already came back as the real page
(title `495 Bachelor's degrees in Germany | Bachelorsportal`). No interstitial was ever observed
(`phase` never became `challenge`). The page did run the challenge platform in the background
(`POST /cdn-cgi/challenge-platform/h/g/precursor/...` seen in the hook log), and no `cf_clearance`
cookie was exposed to `document.cookie`; the window profile is persistent (non-incognito), which
is how the site's own cookies (`studyportals-cookie`, `StudyPortals-trck`) survived between
navigations.

### a) Listing page

- 20 `section.Card.ProgrammeCard` rows, each with title, university, rating `4,2 (94)`, city,
  summary, degree (`B.Sc.`), format (`Full-time`), attendance, and a `/studies/<id>/<slug>.html`
  link; footer link "View Programme Information".
- Result count: `495` in the `<title>` and a `2.2k/4.2k/...` mega-menu counters elsewhere;
  the reliable counter is the title or `nav.Pagination[data-total-pages]`.
- Pagination is real server-side paging:

```html
<nav class="Pagination" data-current-page="1" data-total-pages="25">
  <span class="Text">Page 1 of 25</span>
  <a rel="next" href="/search/bachelor/germany?page=2" class="PaginationButton">…</a>
</nav>
```

### b) Pagination

`?page=2` returns 20 different cards (first card `…/studies/338736/business-finance.html` →
`…/studies/330486/business.html`, `same_first_card: false`). 25 pages × 20 = 495.
The API equivalent is `resultOffset: 20`.

### c) Filter by clicking (mapped window) — works, and reveals the JSON API

Executed in the page: open the `Field of Study` accordion (`article.Filters section.Accordion >
div.Header`, options appeared after **250 ms**), click the option
`label.SelectItem` "Computer Science & IT 98". Result:

- URL changes via `history.replaceState` to
  `https://www.bachelorsportal.com/search/bachelor/computer-science-it/germany`
  (no full page load).
- Title becomes `98 Bachelor's degrees in Computer Science & IT in Germany`; 20 re-rendered
  cards, first `Computer Science - Applied Artificial Intelligence` (IU International
  University of Applied Sciences), chips show `Computer Science & IT`, `Germany`.
- Network: `fetch POST https://omnisearch.bachelorsportal.com/api/search/programmes` → 200,
  request body captured verbatim (discipline id `24`, level `bachelor`, country `DE`) — the API
  quoted in the verdict. No other data XHR exists; everything else is analytics
  (`collect.bachelorsportal.com`, GA, Google One-Tap).
- Tuition facet: the `Tuition Fee` accordion only offers a currency link and "Affordable
  Studies" — **there is no server-side "free" tuition filter**. Free programmes must be filtered
  locally on `tuition.amount == 0` (see numbers below).

Hidden window does **not** work for this: the facet `BodyContent` stays empty (0 children) and
the flow hard-times-out — WebKitGTK gives an unmapped window no usable layout/timers. So any
future click-only interaction needs a mapped (offscreen) window. For the API path this does not
matter.

### d) Programme page

`/studies/12950/criminology.html`, parsed from the `Highlights` block and JSON-LD:

- Title `Criminology`, university `University of Essex`, level `B.A.`, `On Campus`,
  **tuition `289068 SEK / year`** (geo currency, see currency section), `Duration 3 years`,
  `Apply date Jun 2027`, `Start date Oct 2027`, `Campus location Colchester, United Kingdom`,
  `Taught in English`, description, university rating `4.2` (86 reviews, "Top 6% worldwide").
- `script[type="application/ld+json"]` present; top-level `@graph` = `WebPage` (name,
  description, breadcrumb, `hasPart` with `cssSelector: ".js-StructureMarkupData"`),
  `ItemList` ("Scholarships applicable to Criminology"), `BreadcrumbList`.
  **Correction (checker): the JSON-LD *does* carry the structured facts.** `WebPage.mainEntity`
  is a `Course` with `educationalCredentialAwarded: "B.A."`, `timeRequired: "P3Y"`,
  `hasCourseInstance[0].startDate: "2027-10-08"`, `hasCourseInstance[0].location.name:
  "Colchester, GB"`, `provider.name: "University of Essex"`,
  `provider.aggregateRating.ratingValue: 4.2`, and
  `offers: {price: 21500, priceCurrency: "GBP", category: "tuition"}`. So degree, duration,
  start date, campus, university, rating and the **original-currency fee (GBP 21,500/year
  international)** are structured; use them first and keep `Highlights` as the fallback. The
  DOM amount is the geo-converted one (here `289068 SEK`; 289068 / 11.224998 ≈ 25,752 EUR ≈
  21,500 GBP, consistent), so take money from the JSON-LD `offers`, never from page text.
- Ad/partner text is mixed into the body (`€10,000` Studyportals scholarship, `10,000 GBP`
  Global Study Awards) — a naive money regex picks those up, so parse the `Highlights` block,
  not the page text.

### Currency — cannot be pinned through the UI, but does not need to be

- The page renders in **SEK** because the visitor segment is Swedish (IP 90.129.241.55,
  `StudyPortals-trck` cookie `origin_iso:"se"`); the DOM has
  `span.js-currencyText[data-currency-text="SEK"]` and `span.js-currencyAmount`.
- The switcher: programme page `button.js-showLocalizationPreferences`
  ("change nationality / currency") → `#LocalizationSettings` popup with a questionnaire; listing
  pages `button.CurrencySelectorBtn` (same popup). The popup contains two `MultiSelect`
  comboboxes ("Nationality", "Currency SEK - Swedish Krona"). Synthetic pointer/mouse events do
  open the popup, but the option list **never renders** (tried hidden and mapped windows, 4
  comboboxes, 900 ms waits each); no cookie and no localStorage preference appears afterwards.
  So pinning BP's *HTML page* currency is not achievable with synthetic clicks.
- The conversion is client-side: `localStorage["CurrencyRateRepository/rates"]` holds
  `{"source":"EUR","rates":{"USD":{"rate":1.093039,...},"SEK":{"rate":11.224998,...}}}` (165
  currencies). Dropping that key and reloading revealed the endpoint:
  **`GET https://currency.prtl.co/api/v1/rates`** → 200, 8,677 bytes, 66 ms, plain JSON
  `{"failed":false,"document":{"source":"EUR","currencies":{"USD":{"quote":1.093039},...}}}`.
- Cross-check: the omnisearch API returned `10493.1744 USD` for a `9600 EUR` fee
  (`9600 × 1.093039 = 10493.1744` exactly). **So API amounts are a EUR base times the quote.**

**Currency policy for W1.B:** store `{amount, currency}` exactly as the API returns it (always
`USD` today, 17/495 DE rows have no tuition object) plus a normalized `base_amount = amount /
quote(currency)` in EUR using the rates endpoint, with the quote date. Never treat the HTML
page's converted amount as authoritative; use it only as a display cross-check.

### e) Sitemaps (fetched from BP page context, same-origin)

| URL | status | bytes | `<loc>` count | in-page ms |
|---|---|---|---|---|
| `/sitemaps/studies/studies-part-0.xml` | 200 | 1,873,125 | **20,000** | 425 (155 warm) |
| `/sitemaps/search.xml` | 200 | 492,202 | **5,208** | 84 |

Uncompressed XML, `application/xml`; part-0 alone lists 20,000 programme URLs, so the 6 parts
cover ~120k programmes (consistent with the plan's 124k). `search.xml` has 5,208 search-page
URLs (country/discipline/region facets) — a ready-made country × discipline map if we ever need
one. All of this needs the webview: `www.bachelorsportal.com` answers **403** to plain HTTP for
every path tried (pages, `/api/studies/12950`, `/_payload.json`).

### f) DAAD

- `https://www2.daad.de/…/international-programmes/en/` loads in 805 ms (ready 401, 2,478 chars,
  "2512 Programmes available"). No WAF block in the browser.
- API from the same page context: `GET …/api/solr/en/search.json?q=&limit=10&offset=0&degree[]=1`
  → 200, `application/json`, 25,503 bytes in **81 ms**; shape
  `{courses:[{id,courseName,academy,city,languages,beginning,programmeDuration,tuitionFees,
  costString,courseType,isElearning,…}], numResults, additionalData, filter}`.
- **Plain curl also works**: 200, 25,528 bytes, 197 ms (browser UA sent). The "WAF blocks curl"
  note did not reproduce; plain Rust HTTP is an option for DAAD too (verify on Windows).

### g) BP JSON API from page context

`fetch` from the BP page: 200, 42,038 bytes, **402 ms**; total 495, pages 25, 20 rows,
6/20 rows with `tuition.amount == 0`; filtered call (`di=24`) → total 98, first row
`Software Engineering`. Facets as listed above. Same result as plain HTTP, so the page context is
not required.

Plain-HTTP measurements over the whole country (25 pages, 25 requests, 7.19 s wall, 0.29 s each):

- DE bachelor: total 495, pages 25, rows 495, **494 unique ids** (one duplicate → dedupe by id).
- tuition currency: `USD` 478, no tuition object 17; period: `year` 453, `module` 22,
  `full` 3, none 17; **zero-tuition rows 115 (23 %)**.
- US bachelor: **69,035 total, 3,452 pages**. Discipline id → name works: `di=7` →
  "Engineering & Technology" (11,610 rows), breadcrumb carries `name`, `key: "di"` and the slug.
- `limit`, `pageSize`, `searchTerm`, `q`, `currency`, `targetCurrency` are all ignored (page size
  is fixed at 20; there is no free-text parameter).

## Hidden vs mapped window

- Everything that only *reads* SSR HTML/JSON works in a fully hidden window (`visible(false)`):
  listing, page 2, programme page, sitemap, DAAD, the JSON APIs, and the FX-rates reload.
- Facet *option rendering* requires layout: with `visible(false)` the accordion body stays empty
  and the click flow times out (40 s); with `visible(true)` at `(-24000,-24000)` +
  `skip_taskbar(true)` the options render within 250 ms.
- No window ever became visible to the user in the hidden runs (`window_visible: false` in every
  Run A scenario). In Run B the window is mapped (`window_visible: true`) but positioned far
  offscreen; the app exits and destroys it at the end of the spike. On Windows this needs the
  check listed below (WM/monitor clamping).

## Security surface

- **No capability was added and none is needed.** The data path is Rust → page (eval) →
  callback; there is no command for the page to call.
- The remote page nevertheless gets `window.__TAURI_INTERNALS__` injected (Tauri injects IPC into
  every webview). It is inert here: the `webfetch` window has no capability, so every invoke is
  denied. Evidence captured in the page:
  - `__TAURI_INTERNALS__.invoke("__uniworld_acl_probe__")` →
    `"__uniworld_acl_probe__ not allowed. Plugin not found"`.
  - The notification shim injected by `tauri-plugin-notification` fires on load and is rejected:
    `notification.is_permission_granted not allowed on window "webfetch", webview "webfetch",
    URL: https://www.bachelorsportal.com/ … referenced by: capability: default,
    permission: allow-is-permission-granted`.
  If we want zero IPC in that window, the only supported route is a Tauri version that allows
  disabling IPC per window; not worth it — the ACL already fails closed, and
  `capabilities/default.json` still scopes `main` only.
- Rate limiting: one request per host per 2 s enforced in `HiddenBrowser::fetch`; one in-flight
  request (single hidden window); no `?kw` search URLs are used (`www` robots.txt disallows
  `/search/*?kw` and otherwise allows `/`).
- **robots.txt caveat (checker, re-checked 2026-11-30):**
  `https://www.bachelorsportal.com/robots.txt` → 200, `Allow: /` plus `Disallow` for
  `/search/*?kw`, `/Admin/`, `/cdn-cgi/`, `/Offline.*`, `/gsi/`, `/*.map$`.
  But `https://omnisearch.bachelorsportal.com/robots.txt` → **200, `User-agent: *` /
  `Disallow: /`** — the host the headline recommendation calls directly disallows all automated
  access. `currency.prtl.co` was not checked for robots. Interactive, user-initiated searches
  are arguably not crawling; the full-country indexing option below (3,452 requests) is, and is
  disallowed as written. **Planner decision needed before W1.B depends on plain HTTP to
  `omnisearch`.**

## Impact on the W1.B / W3 adapters

- `SourceAdapter::list(query)`: plain HTTP, `POST /api/search/programmes`. A Finder search
  (country + discipline ± degree/duration/attendance) is **one request for 20 rows**, ~0.3 s; the
  UI can page with `resultOffset` (a 100-row result = 5 requests ≈ 1.5 s unpaced, ≈ 10 s under
  the 2 s/host pacing). Local filtering stays trivial (free = `tuition.amount == 0`,
  language/degree/duration from `standardFacts`).
- Full-country indexing is only needed if we want offline search/coverage counts:
  DE 495 rows = 25 requests; US 69,035 = 3,452 requests (≈ 17 min at 0.3 s, ≈ 1.9 h at the 2 s
  pacing). That is a planner decision; nothing in this spike requires it.
- `detail`: hidden webview on the `/studies/<id>/…` page, parse the `Highlights` block
  (+ JSON-LD name/description). 0.7–1.2 s per page including Cloudflare. Sitemaps: same route,
  used for URL discovery/refresh, 20k URLs per XML part.
- Discipline id ↔ name/slug: call the API with only that `di` and read `breadcrumbs[].name/url`.
- DAAD: either plain HTTP (worked) or a DAAD page context (81 ms); note the response shape is
  `{courses,…}`, not `{docs,…}`.
- Gotchas measured: one duplicate id across DE pages; 17/495 rows without tuition; facet counts
  in a filtered response are sometimes portal-wide (`lv: master 317` inside a bachelor-only
  call) so recompute counts locally; the HTML page's currency is geo-derived and not pinnable.

## Windows: what must be verified there (cannot be tested here)

1. `cargo build` with the Windows toolchain and Tauri 2.12.7; run
   `$env:UNIWORLD_SPIKE="full"; $env:UNIWORLD_SPIKE_OUT=".plans/w0-2-spike-last-run.json"; .\src-tauri\target\debug\uniworld.exe`
   (PowerShell). Confirm it exits 0 and writes the JSON.
2. `Webview::eval_with_callback` on WebView2: verify the probe object round-trips (nested
   `null`s, numbers, strings) and that a throwing script surfaces as `error` (add a deliberate
   throw). WebView2 < 121.0.2277.86 swallows exceptions — check the installed runtime version.
3. Hidden window (`visible(false)`) + WebView2: confirm the page actually loads, `readyState`
   reaches `complete`, timers are not throttled into the 30 s budget, and Cloudflare passes.
   WebView2 may suspend an occluded/hidden window — if the challenge stalls, that is Windows-only
   and needs the mapped-window fallback.
4. `WebviewUrl::External` initial load: we already re-issue `navigate()` after creation; confirm
   no deadlock (Tauri's docs warn the builder deadlocks in synchronous commands/event handlers —
   this code builds the window from a spawned async task, keep it that way).
5. Cloudflare with the Edge user agent (`Edg/…`): if blocked, set
   `UNIWORLD_SPIKE_UA="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like
   Gecko) Chrome/131.0.0.0 Safari/537.36"` and re-measure.
6. Offscreen mapped window on multi-monitor: confirm `(-24000,-24000)` is not clamped onto a
   monitor, `skip_taskbar(true)` hides it from the taskbar/Alt-Tab, and DPI scaling does not
   change the facet layout.
7. `is_visible()` semantics and `navigate()` on a hidden window; `window.url()` after a
   client-side `replaceState`.
8. Profile/cookies: confirm the CF clearance cookie persists across runs in the WebView2 user
   data folder (fewer challenges, like on Linux).
9. Reachability of `omnisearch.bachelorsportal.com`, `currency.prtl.co` and `www2.daad.de` from
   the Windows box, and that the JSON payloads match the Linux sizes/keys.
10. Remote-page IPC: confirm `__TAURI_INTERNALS__` exists but is denied exactly as on Linux
    (Windows uses `window.chrome.webview.postMessage`); no capability is granted.
11. If a mapped window is ever needed in production (only for click-only interactions; not for the
    API path), check for a visible flash and for focus stealing.

## Files changed

- `src-tauri/src/webview_fetch.rs` (new): hidden-window fetcher + dev spike scenarios.
- `src-tauri/src/lib.rs`: `mod webview_fetch`, manages `HiddenBrowser`, spike setup hook, clears
  config windows in spike mode, `run(context)`. (Checker: the spike flag is now also
  `cfg!(debug_assertions)`-gated, so a `UNIWORLD_SPIKE` env var in a release binary can no longer
  clear every window and leave an invisible app.)
- `src-tauri/Cargo.toml`: adds `tokio` (`time`, `sync`) — already in Tauri's tree.
- `src-tauri/Cargo.lock`: refreshed. **The committed lock was stale** (it predated
  `tauri-plugin-notification`/`tauri-plugin-updater`/`zip`/`zbus`… in `Cargo.toml`, so it could not
  build); `cargo` completed it on the first build.
- `src-tauri/capabilities/default.json`: **pre-existing build blocker fixed** — the file contained
  `//` comments, which `tauri-build` parses as strict JSON (`failed to parse JSON: key must be a
  string at line 8 column 3`), so nothing in the repo built at this commit. The note is now in the
  `description` string; **no permission changed**.
- `.plans/w0-2-spike-report.md` (this file), `.plans/w0-2-spike-data.json` (evidence).

## Checks

- `cargo check --manifest-path src-tauri/Cargo.toml` (debug) → clean, no warnings.
- `cargo check --release` → **21 dead-code warnings** (checker): every `HiddenBrowser` item is
  unused until a W1.B command calls `fetch`. Expected for a spike, but a release/CI profile will
  not be warning-clean until the fetcher is wired (or the module is gated).
- `cargo build` (debug) → succeeds; all scenarios above were produced by running that binary.
- `bun install`, `bun run build` (needed so `generate_context!` finds `dist/`).
- No Rust unit tests were added for the fetcher (it needs a live webview/network).

## Repro

```bash
cd <worktree>
bun install && bun run build
cargo build --manifest-path src-tauri/Cargo.toml
UNIWORLD_SPIKE=full UNIWORLD_SPIKE_VISIBLE=1 WEBKIT_DISABLE_DMABUF_RENDERER=1 \
  UNIWORLD_SPIKE_OUT=.plans/w0-2-spike-last-run.json \
  ./src-tauri/target/debug/uniworld
```

`UNIWORLD_SPIKE=probe` stops after the filter-panel inventory instead of clicking;
`UNIWORLD_SPIKE_ONLY=a,c,d` runs a subset; `UNIWORLD_SPIKE_VERBOSE=1` logs every poll.

## Open problems / risks

1. **Currency not pinnable via the page UI.** Solved by normalizing with
   `currency.prtl.co/api/v1/rates` (EUR base); the HTML amount stays geo-derived (SEK here) and
   must not be used as the canonical number.
2. **Facet counts from the API are not always filter-scoped** — recompute locally before showing
   counts; also 1 duplicate id in 495 DE rows (dedupe).
3. **17/495 DE rows have no tuition object** (must render "Not published", not "free").
4. Filter clicking needs a mapped window (offscreen) and even then the currency MultiSelect does
   not open to synthetic clicks; only trust the API/DOM-read paths. If a future requirement needs
   a click-only interaction, budget for a visible-but-offscreen window and per-widget probing.
5. The 2 s/host pacing makes a full-country index slow (US ≈ 1.9 h). The omnisearch host is not
   Cloudflare-gated, but its **`robots.txt` is `Disallow: /`** (see Security surface), so the
   background-indexing option is disallowed as written; the planner must decide between
   user-initiated single searches only, a sanctioned data route, or accepting the rule
   violation — not just a lower cadence.
6. No free-text search parameter exists on the omnisearch API; career → discipline id mapping must
   come from our own keyword→`di` mapping (ids/names obtainable one request per discipline).
7. Windows items above are unverified by construction (no Windows machine here).
