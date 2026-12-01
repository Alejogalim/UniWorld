# 41 — Master plan: make UniWorld fast, then make it work

Status: draft, 2026-11-30. Replaces the unwritten `41-43` from session `01a22b8d`.
Research: m1 agents `RepoInventory`, `ModelResearch`, `SourceResearch` (2026-11-30). Repo baseline: HEAD `2ee7f49`, `bun test` 376 pass.

## Decisions (user, 2026-11-30)

- All users are adults. Sales and monetization come later; the goal now is that it works.
- AI budget: OpenRouter ($10 credit) + CommandCode GOAT (API allowed). Test phase: only the user runs it; friends' access is out of scope for now.
- Bachelorsportal (BP) is the main source because of its coverage and fields. Grey area accepted: personal use, low volume, cached, credited. When a country has a better national finder, that country uses it.
- Globe starts in 3D. A button switches between 3D and 2D. It must look stunning and run without lag on weak hardware (Linux, Windows, macOS).
- +15–25 MB app size is fine.
- Scope: every BP country first. Latin America and other gaps later.
- Finder filters: country **or** continent, career (field of study), free / not free.
- The frozen-folders rule is dropped. File ownership is assigned per task instead (see Execution).
- Bar for everything: highest quality and near-instant. Every wave has a speed gate, not only a feature list.

## Core idea

The AI never names universities or numbers. Candidates come from data we actually fetched. The AI plans queries, ranks, extracts, and talks.
Every fact shown is one of: **Verified** (quote + link + date), **Not published** (official link), **Conflicting** (both values + quotes).
Search always returns rows; facts that cannot be found say so.

## Freshness

- **Finding** (which programmes match) may use cached listings up to 30 days old; if BP filters work by clicking (W0.2), listings are live anyway.
- **What the student reads** is fetched fresh: opening a programme reloads its BP page and the university's official page if the cached copy is older than 7 days. Every fact shows "checked on <date>" and its link.
- **Official page wins.** BP or a national feed disagreeing with the university → "Conflicting" with both quotes. Deadlines and intake dates come only from the official page; missing → "Not published" + link.
- A programme found in a stale listing but gone on the live page is marked "no longer listed".

## Sources per country

| Region | Primary | Access | Notes |
|---|---|---|---|
| All 120 BP countries | Bachelorsportal | Hidden Tauri webview (Cloudflare blocks plain HTTP, verified 403) | 124k programmes. Filters are not in the URL: parse rows, filter locally. Tuition is geo-localized: store `{amount, currency}` as seen, pin currency. |
| France | Parcoursup cartographie | Open JSON/CSV, no key | 25.8k formations |
| Australia | CRICOS CSV | Open CSV, no key | 25.6k courses with tuition, level, language |
| Finland | Studyinfo Konfo API | Open JSON, no key | 7.5k programmes |
| UK | BP + Discover Uni | Open JSON (undocumented) | 30.6k courses, no tuition; verifies BP |
| Germany | DAAD API + BP | JSON, WAF blocks curl, call from webview | Hochschulkompass offline (security incident) |
| US | BP + College Scorecard | JSON, free key | Scorecard = institution facts only |
| NL, ES, IE, IT, SE, CA, JP, KR, rest | BP | webview | National registers are HTML/SPA only; later enrichment |
| Latin America | later | — | BP has almost nothing (MX 59, BR 4, CO/CL absent). Later: Chile mifuturo, Colombia SNIES, Brazil e-MEC (webview) |

Two transport classes: webview (BP, DAAD) and plain Rust HTTP (everything else). Open-data feeds can be bundled at build time; BP data stays in the user's local cache, never shipped in the app.

## Models

Source: OpenRouter `/api/v1/models` + `/endpoints`, Artificial Analysis index, CommandCode docs (m1 research; prices need a re-check before we commit).

| Job | Pick | Runner-up | Why |
|---|---|---|---|
| Extraction (page → JSON facts + quotes) | DeepSeek V4.1 Flash, reasoning off | GLM-5.3 Flash | Best quality under $0.6/M output; ~$0.0004/page |
| Query planning + ranking | DeepSeek V4.1 Flash | GLM-5.3 Flash | Same client and schema; ~$0.00014/call |
| Profile notes | DeepSeek V4.1 Flash | Claude Haiku 5.5 | Internal text; cheap is fine |
| Counselor chat | Claude Haiku 5.5, reasoning off (from bake-off) | DeepSeek V4.1 Flash, reasoning off | Warm, strong ES/EN, prompt caching, 141–174 tok/s; ~$0.007 per 20-turn session. GLM-5.3 Flash never for chat (thinking cannot be turned off). Details: `43-counselor.md` |

- Route the cheap jobs through CommandCode GOAT (DeepSeek/GLM at 10× credit, about 3.4× cheaper than OpenRouter). Smoke-test `json_schema` there first.
- Counselor on OpenRouter. Estimated cost per student journey (counselor session + career ideas + searches + 5 opened programmes): ≈ $0.02–0.06 → $10 ≈ 150–500 full journeys. Today's search really costs ≈ $0.026 (3 Exa fees per search); source-first search removes Exa from search entirely.
- Spend where quality is decided: chat stays fast and cheap; the career-ideas synthesis (one call per session) gets a stronger model if the bake-off shows it is measurably better (≈ $0.03 extra per session).
- OpenRouter fallback chain `models: [deepseek-v4.1-flash, glm-5.3-flash, gpt-6-luna]`. Budget at list price, not promo price.
- Final counselor pick by bake-off with the existing `scripts/eval` harness.

## Known problems (file:line at `2ee7f49`)

**Performance**
- P1 Globe never stops animating: `src/ui/globe/Globe.tsx:257,262-274`.
- P2 Cap curvature 2 (~6× triangles) + MSAA on: `Globe.tsx:214,222` (10.3 → 3.0 ms/frame measured without AA).
- P3 Blur over the live canvas: `src/index.css:652-663`, `Finder.tsx:46,529`.
- P4 11 MB registry parsed on UI thread, 1.45–1.66 s freeze, ~75 MB: `src/core/app.ts:39-57`, `rorStore.ts:101-181`.
- P5 All 272 flags in the entry chunk: `src/ui/components/Flag.tsx:2`.
- P6 Full-window route fades: `AppShell.tsx:164-175`, `Onboarding.tsx:189-202`.
- P7 1.9 MB unused `src/assets/imgA`.

**Finder (why it returns almost nothing)**
- F1 Page cache never hits: `src/store/pageCache.ts:34-41` vs `webFetch.ts:303`.
- F2 Empty-text search hits accepted: `finder/index.ts:72`, `ai/openrouter.ts:44-65`.
- F3 Keywords under 6 chars ignored ("Law", "Art", "AI"): `finder/programme.ts:79-81`.
- F4 School programme (IB/AP/US) passed as the degree: `ai/prompts.ts:330,343`.
- F5 Only 7 countries hinted: `webFetch.ts:128-167`, `config.ts:12`.
- F6 `MIN_VERIFIED_RESULTS=3` dead-ends instead of degrading: `config.ts:23`.
- F7 Search cache key ignores profile: `store/search.ts:6-14`.
- F8 Detail failure cached silently: `detail.ts:281-283,315`.
- F9 `allowedDomains` mixes domains and URLs: `detail.ts:235-241`.
- F10 Candidates are AI-first; no source-first path: `rank.ts:57`.

**Counselor**
- C1 Fixed 6-question quiz, not a conversation: `intake.ts:24-89`, `useCounselor.ts:121-127,264-272`.
- C2 Career gate needs 8 messages, quiz has 6: `config.ts:71` vs `intake.ts:4`.
- C3 Two serialized LLM calls per turn, notes one answer stale: `counselor/index.ts:106-126`.
- C4 Counselor never updates the profile, so the finder learns nothing.

**AI plumbing**
- A1 Notes inside the system prompt break caching: `prompts.ts:150-152,305-310`.
- A2 `zdr: true` hard-coded, narrows providers: `openrouter.ts:120,149,181,231,275` → `data_collection: "deny"`.
- A3 `json_object` instead of `json_schema`, no `require_parameters`: `openrouter.ts:122,151`.
- A4 No `session_id` / cache key.
- A5 One model setting for every job; no CommandCode provider.

**Platform**
- X1 No Rust fetch or webview command: `src-tauri/src/lib.rs`.
- X2 Webview has raw `sql:allow-execute`: `capabilities/default.json:15-16`.
- X3 No 2D map, no toggle, no performance mode.
- X4 No `src/core/sources`, no per-source rate limit, cache, or credit line.

## Targets

| Metric | Now | Target |
|---|---|---|
| Startup JS | 1,196 KB | ≤ 750 KB |
| First-search freeze | 1,451 ms | ≤ 50 ms |
| Idle Finder CPU | always animating | ≤ 3% of a core |
| JS heap for registry | ~91 MB | ≤ 10 MB |
| Finder first frame | — | ≤ 400 ms |
| Globe frame time on weak GPU | 10.3 ms | ≤ 4 ms (3D), ≤ 1 ms (2D) |
| Search with ≥1 row, BP country | ~0% | 100% |
| Opened programme with ≥3 Verified facts | — | ≥ 70% |
| Counselor time to first token, p50 / p95 | 1.5–4 s (estimated) | ≤ 0.8 s / ≤ 2 s |
| Career ideas visible | 15–40 s | first card ≤ 3 s |

## Waves

### How we execute

- **Planner (Opus, main session):** writes contracts, one spec per task (files owned, steps, acceptance with numbers), all AI prompts the product depends on (counselor system prompt, extraction schemas), reviews every diff, merges. Never builds big features itself.
- **Builders (DeepSeek V4.1 Flash, m1):** one per task, own git worktree, only its listed files; runs only its own tests + typecheck.
- **Checker per task:** a fresh m1 that did not write the code reviews diff vs spec and runs the task's checks. High-risk tasks (W0.2 webview, W1.B fetch layer, W3.B detail, anything touching `Verified`) also get an Opus reviewer pass.
- **Gates, not opinions:** a task merges only when its acceptance numbers are met (tests, frame time, TTFT, cost per open, screenshots for UI).
- **Parallel:** 3 code tracks at a time; pure data tasks (`CountryRules` per country, importers) may run as extra tracks because they touch no shared code.
- **User checkpoints:** after W0.2 (decision), after W1.A/W2.A (look and feel), after W2.C (read counselor transcripts), after W3.B (open real programmes).

### Order

1. **W0.1 contracts + W0.4 AGENTS.md** (planner, first, blocks everything).
2. In parallel: **W0.2 webview spike**, **W0.3 fixes**, **W0.5 eval harness v2**. Data track starts: **W2.D CountryRules** for Germany (anabin) — it is independent data.
3. **Decision gate** on W0.2 → finalize the BP adapter spec.
4. **W1.A globe**, **W1.B fetch layer + BP adapter**, **W1.C AI plumbing + counselor speed**. Data track continues: CountryRules NL, UK, IE, SE, FI.
5. **W2.A 2D map + toggle**, **W2.B registry + importers**, **W2.C counselor quality**. Data track: CountryRules FR, ES, IT, US, CA, AU, rest.
6. **W3.A finder**, **W3.B detail**, **W3.C UI weight**.
7. **W4** bake-off, evals + CI gates, SQL hardening, installers.

W0.3 is limited to fixes that survive the rewrite: page cache (F1), self-grounding hole, `allowedDomains` (F9), search cache key (F7), cancel on leave. F2–F4, F8 live in the AI-first search path that W3.A replaces; skip them unless W3 slips.


### W0 — foundation (about 1 day, mostly sequential)

- [x] W0.1 Contracts (planner): `FactStatus`, `ProgrammeRow`, `SourceAdapter { id, countries, list(query), detail? }`, `Money {amount, currency}`, `FetchPort` (http | webview), per-job `ModelConfig`. Write `.plans/42-contracts.md` + `contracts.ts`.
- [x] W0.2 Webview spike (decision gate) on Linux and Windows: a hidden Tauri webview passes Cloudflare, loads a BP listing page and a `/studies/<id>` page, returns text/DOM to Rust; pin currency; DAAD JSON through the same path. Measure: time per page, does it pass the challenge, does it need a visible window. If it fails → BP via the user's opened window or drop to national feeds + official pages.
  - Result (`.plans/w0-2-spike-report.md`): Linux passes Cloudflare every run; programme page ≈ 0.7 s, listing ≈ 1.1 s. BP's own search API (`omnisearch.bachelorsportal.com/api/search/programmes`) answers plain HTTP with filters (country, discipline, degree, duration…), 20 rows per page, tuition `{amount, currency, period}`. Its robots.txt is `Disallow: /`. Currency is geo-derived; normalize with BP's rate table (EUR base). Programme pages carry JSON-LD `Course` (credential, duration, start, price). Windows still to verify (list in report).
  - Filter strategy test: BP's own filters (country + field + tuition) only work by clicking in the page, not through the URL. Test whether the hidden window can apply them by clicking and read the filtered result. If yes → fetch only the filtered rows per search (small and fast). If no → fall back to fetching the whole country listing and filtering locally, cached 30 days; big countries (US ~70k, UK ~21k programmes) then need a one-time background index per country.
- [x] W0.3 Fixes: page cache, self-grounding hole, `allowedDomains` (+ OpenRouter `include_domains`), search cache key, cancel on leave.
- [x] W0.4 `AGENTS.md`: conventions, checks (`bun test`, `bun run typecheck`, `bun run check:i18n`, `cargo check`), `WEBKIT_DISABLE_DMABUF_RENDERER=1`, ownership-per-task rule replacing the frozen rule. Restore the product spec `Design.md` (`git show 82a3652:Design.md`) as `PRODUCT.md`.
- [x] W0.5 Counselor eval harness v2 (`43-counselor.md`). Baseline (DeepSeek V4.1 Flash, 12 personas × 16 turns): quality 76.1, TTFT p50 1,457 ms / p95 3,206 ms, 50/192 empty replies, careers p50 14.4 s.

### W1 — three parallel tracks

- [x] W1.A Globe performance. Idle Finder 0 frames (was 288 in 5 s), main thread 3% idle (was 37%), drag p95 4.4 ms (4× CPU throttle p95 14.8 ms), first frame ~560 ms, visual parity checked. Report `.plans/w1-a-perf-report.md`.
- [x] W1.B Fetch layer + Bachelorsportal source (rules agreed 2026-11-30: search-only, ≤ 5 pages, 1 req/s, 7-day cache, EUR normalization, credit once per page).
- [x] W1.B done: BP Germany + Computer Science → 98 rows, first 20 in ~0.3 s, all in ~4.2 s, cached repeat 0 ms. Rust net layer blocks private/loopback hosts.
- [x] W1.C AI plumbing + counselor speed: chat on Haiku 5.5 → TTFT p50 577 ms / p95 729 ms, 0 empty replies, quality 83.8 (3 personas), careers 4.4–5.7 s.
- [x] W1.C2 follow-ups: AI transport on the Rust shared client (`net_fetch`/`net_stream`, plugin-http removed), CommandCode sends `reasoning_effort` (not verified live), plan/rank/extract on `JOB_MODELS`, `jobClients` cleared when the provider, model or key changes.

### W2 — three parallel tracks

- [x] W2.A 2D Equal Earth map + 3D/2D toggle (starts 3D, remembered) + one-time performance suggestion. 2D idle 0 frames, pan/zoom p95 ≤ 0.9 ms even at 4× CPU / SwiftShader.
- [x] W2.B1 Registry in Rust SQLite: startup registry work 2.0–2.2 s → ~2–9 ms, query p95 ~1.2 ms, 0 parity mismatches over 31,392 records; `data/registry.sqlite` 19.4 MB.
- [x] W2.B2 National sources (FR Parcoursup, AU CRICOS, FI Studyinfo, DE DAAD, GB Discover Uni) + routing + merge; first rows 0.2–1 s. Licence note: Discover Uni terms forbid commercial gain without permission.
- [x] Career facts table (O*NET 31.0 + ESCO 1.2.1 + BLS 2025–35): 1,405 occupations, EN/ES, 2.6 MB, lookup < 1 ms, LatAm Spanish synonyms.
- [x] W2.D CountryRules done and fact-checked: DE, NL, UK, IE, SE, FI, FR, ES, IT, US, CA, AU. Next: the rest of the BP countries (route + visa basics first).
- [x] W2.C Counselor rebuild: no stepper, 5-core-area gate, one call per turn with hidden facts block, editable profile chips, careers v2 streamed (safe/fit/stretch, next steps), career → finder hand-off. Same-judge comparison vs baseline: +0.016 judge score, 0 empty replies (was 50/192), TTFT p50 ~0.55 s.

### W3 — finder and detail on real data

- [x] W3.A Source-first finder: always real rows, free-only per student from CountryRules, streamed top-30 AI ranking (first rows p95 0.87 s, first ranked update p95 2.8 s, final 5.0 s), old AI-first finder deleted, Shortlist on programme rows, Settings → About / Data sources.
- [x] W3.B Programme detail page: rules instantly, BP portal layer, official pages, streamed extraction, localized personal verdicts; 6/6 live programmes with Verified facts, first facts p50 4.6 s / p95 10.9 s, ≈ $0.0085 per open (paid search fallback still common).
- [x] W3.C UI weight: startup JS 1,235 → 681 kB, lazy screens, flag assets, lazy i18n, no English flash for Spanish users.

### Leftovers found during W1–W3

- [x] W1.C2: see W1. Still open: a live check that CommandCode reasoning is really off (needs a key).
- [x] Career facts into career cards: deterministic table match on the card title (score ≥ 0.9, else `facts` null, no model call); cards show tasks, entry education, outlook, source credit.
- [x] Careers dataset loads lazily (`loadCareerTable()`, its own async chunk of 2.68 MB); the shared `Input` chunk dropped from 3,361 kB to 682 kB. About uses `data/careers/meta.json`.
- [x] Globe/2D map mounts two frames after the Finder panel's first paint (measured +27 ms); the ~330 ms construction no longer blocks first paint.
- [x] `citizenship` → `nationalities` cutover (migration 013); onboarding asks for nationalities, residence, diploma and intake year in one optional step.
- [x] Finder results header: country chips are one row that scrolls sideways, so the results list keeps the remaining height.
- [ ] Detail cost: fewer paid searches (better official programme discovery) to reach ≤ $0.003 per open; measure the BP outbound-link path in the app.
- [ ] 2D map: pan clamp at fit, DPR change on monitor switch, labelled markers.

### W6 — user-reported fixes (2026-12-01)

- [x] Programme detail: IB subject parsing for KMK rule (any A/B language, IB social-science titles); unreadable subjects ask instead of "Not yet".
- [x] Programme detail: listing data (DAAD/BP) fills duration, language, start dates as "Listing data" facts; official value wins, disagreement = Conflicting; footer duplicate removed.
- [x] Programme detail: DAAD rows discover the official programme page from the free DAAD page (0 paid searches); fee row suppressed when rules give the fee; raw i18n keys and lowercase fee sentence fixed.
- [x] Counselor opening question rewritten (en/es/vi).
- [x] Lag: screens swap without the 180 ms route fade, sky holds on Finder, Settings/My unis prefetched, country filter indexed once, chat composer measures once; sky is one opaque layer (haze merged). WebKitGTK prod: chat typing p95 19 → 11 ms, Finder dock 35 → 20–22 ms, navigation to Settings/Counselor 116/220 → 34/25 ms. Report `.plans/w6-perf-report.md`.

### Still open (2026-12-01)

- [ ] Live check in the app (needs paid calls, ask the user first): DAAD detail page facts + official link, IB verdict, AI streaming/cancel over the Rust client, CommandCode `reasoning_effort: off`.
- [ ] Finder dock typing p95 20–22 ms vs 20 ms target: the remaining cost is the full-window globe; decide whether to pause/shrink it while typing.
- [ ] IB subject titles in Spanish/German are asked, not translated.
- [ ] Re-measure detail cost per open after the DAAD discovery fix; target ≤ $0.003.
- [ ] 2D map: DPR change on monitor switch, labelled markers.
- [ ] CountryRules for the remaining Bachelorsportal countries (12 done); US College Scorecard adapter (named in W2.B2, not built).
- [ ] Commit result artifacts for W1.C, W2.C, W3.A, W3.B numbers (today prose only).
- [ ] Decide the unmerged pre-plan branches `feat/finder-globe-framing` and `design/logo-options`.

### W4 — quality and shipping

- [ ] W4.1 Counselor model bake-off (Haiku 5.5, DeepSeek V4.1 Flash, GPT-6 Luna; reasoning off) with harness v2.
- [ ] W4.2 Finder evals per BP country sample; committed baseline; CI gates for the targets above.
- [ ] W4.3 X2: move SQL behind Rust commands, remove `sql:allow-execute` from the webview.
- [ ] W4.4 Installers tested on a weak Windows laptop, Linux, macOS.
  - Windows checks from `.plans/w0-2-spike-report.md` (7 items) and the updater signing key are part of this.

### Later

- Latin America sources (Chile, Colombia, Brazil, Mexico, Argentina).
- AI access for friends without their own key (invite code + per-person key, or shared key with limits).
- Sales / monetization.

## Open questions

None blocking W0. The BP filter strategy is decided by the W0.2 test.
