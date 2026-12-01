# 44 — Programme detail page: personal, verified, instant, cheap

Status: draft, 2026-11-30. Part of `41-master-plan.md` (W0.1, W0.3, W2.B, W2.D, W3.B).
Evidence: m1 `DetailReview` (current code, file:line) and `RequirementsResearch` (primary sources checked 2026-11-30). Costs and latencies are estimates until measured.

## What the student gets

Finder shows matching programmes (career + country or continent + free / not free). Clicking one opens a full page **for this student**:

- **Can I apply?** Recognition of their diploma (IB, AP/US diploma, national diploma), subject/grade prerequisites, entrance exams, language test and minimum score, compared with what they have.
- **What will I pay?** Their fee status (home / EU / international / statutory / exempt) and the fee for that status, plus waivers and scholarships.
- **When and how?** Application route (UCAS, Studielink, uni-assist, Parcoursup, Common App, direct…), deadlines for the next intake, documents.
- **Visa:** whether they need one, proof-of-funds amount, language floor.
- **The programme:** duration, language, start dates, campus, overview.

Every item: Verified (quote + link + checked date) / Not published (official link) / Conflicting (both quotes). Personal verdicts say "you meet this", "you don't yet", or "we need one more answer" — never a guess.

Programmes not clicked cost nothing beyond the listing row.

## Where the time and money go today

- Per click: 4 Exa searches via an LLM call each (+4 more if the domain filter breaks), up to 4 page fetches, one 18k-token non-streaming extraction. ≈ $0.04 typical, $0.075 worst; 8–18 s p50, > 25 s p95 (`detail.ts:88-95,132-153,248-310`).
- Per search: 6 provider calls incl. 3 Exa ≈ $0.026. The master plan's "$10 ≈ 900 searches" ignored the Exa fee; real today ≈ 380.
- Page cache never hits (F1), so every open refetches.
- Nothing is personalized: no profile in the prompt or the cache key (`prompts.ts:478-484`, `detailCache.ts:17-21`).
- Fact model is 9 flat strings: no per-intake deadlines, no route, no fees by status, no diploma requirements, no Conflicting, "Not published" has no link (`contracts.ts:28-35,146-159`, `citationValidator.ts:126-128`).
- **Self-grounding hole:** the model's own prose is indexed as a source, so a "quote" can be the model quoting itself (`openrouter.ts:52-57,68-78,235-242`). Must be fixed before anything else is called "Verified".
- Leaving the page doesn't cancel the request; it keeps billing (`UniDetail.tsx:156,162`).
- Loading = one spinner line, then everything at once (`UniDetail.tsx:431`).

Good part to keep: detail work is already click-only on the OpenRouter path. The OpenCode path does detail-grade extraction for up to 12 unclicked universities per search (`suggest.ts:237-328`); that goes away with source-first search (W3.A).

## Design: four layers, each shows as soon as it's ready

| Layer | When | Source | AI | Cost | Target time |
|---|---|---|---|---|---|
| 0 Personal rules | instantly on click | bundled `CountryRules` + profile | none | $0 | ≤ 100 ms |
| 1 Listing data | instantly | the row already fetched (BP / national feed) | none | $0 | ≤ 100 ms |
| 2 Portal page | on click | BP programme page (webview), DOM parse | none | $0 | ≤ 2 s |
| 3 Official pages | on click | university programme + admissions + fees pages | 1 extraction | ≈ $0.001–0.003 | p50 ≤ 5 s, p95 ≤ 12 s |
| Cached | any later open < 7 days | SQLite | none | $0 | ≤ 100 ms |

Layers 0–2 give a useful page in about two seconds with no AI. Layer 3 upgrades items to Verified as they validate (streamed JSON, sections fill in one by one).

### Layer 0 — `CountryRules` (deterministic, the biggest win)

A versioned, bundled table per country, each rule with citation and `effectiveYear`, refreshed yearly. A few hundred KB.

- **Fee status** `(nationalities, residenceCountry, residenceYears, priorDegree, permit) → home | eu | statutory | international | exempt`. Fully computable for UK, IE, NL, DE, SE, FI, FR; class-level for IT, ES, US, CA, AU. Includes national amounts (NL statutory €2,694, FR €178 / €2,902, DE Baden-Württemberg €1,500/semester non-EU, IE contribution, SE/FI "non-EU pays").
- **Recognition** `(diplomaCountry, diplomaType, subjects/scores, examYear) → direct | subjectRestricted | foundationYear (Studienkolleg) | oneYearStudy | unknown`. Germany from the **anabin public API** (snapshot yearly; parse `casegroups` rules, not `hzq` alone — e.g. Colombian Bachiller needs Saber 11 ≥ 200 + 1 year of university). Italy from Universitaly Annex 1, Spain from UNEDasiss country rules, hand-curated for the rest.
- **Route and national deadlines** per intake year: UCAS, CAO (1 Feb), Studielink (15 Jan numerus fixus / 1 May), uni-assist windows, Parcoursup calendar, Universitaly pre-enrolment, universityadmissions.se (15 Jan), Studyinfo joint application (7–21 Jan English-taught), UAC, OUAC, Common App norms.
- **Visa** class, proof-of-funds amount (DE blocked account €11,904, SE SEK 10,656/month, FI €800/month…), visa-level language floors and nationality exemption lists.

"Free / not free" in the finder is computed from these rules for **this** student, not taken from BP's label (BP tuition is geo-localized and doesn't know the student's status).

### Layer 2 — BP programme page

Deterministic DOM parse (verified clean: degree, title, university, tuition + currency, duration, apply/start dates, campus, language). Shown as "Data from Bachelorsportal — check the official page". Also gives the university link used to find official pages.

### Layer 3 — official pages, one extraction

1. **Find pages without paid search:** university site sitemap + known paths (programme, admissions/international, fees) via the existing crawler, through the shared Rust HTTP client; webview only if blocked. One web search (Exa, ~$0.007) only when the crawler finds nothing. Fixed `allowedDomains` (bare hosts).
2. **Send only relevant text:** keyword windows for fees, deadlines, entry requirements, language, the student's diploma name, and the national route — target ≤ 8k tokens instead of 18k.
3. **One streamed `json_schema` extraction** (DeepSeek V4.1 Flash, reasoning off, via CommandCode GOAT). Diploma-neutral: extracts requirements for all diplomas it finds, not just this student's → shareable across students.
4. **Validate every quote** against the fetched page text only (never model prose). Official page beats BP and rules; disagreement → Conflicting with both quotes. Deadlines and apply links must come from the official site.
5. **Cache** per programme (canonical programme id = official URL or BP id, not lowercased name), 7 days, with a text fingerprint so a re-check only re-extracts changed pages.

### Layer 4 — personal verdicts (code, not AI)

Compare profile to extracted requirements + rules: IB points / HL subjects vs threshold, AP subjects, test score vs minimum (CEFR mapping), nationality/residence vs fee status, diploma vs recognition. Output per item: meets / doesn't yet / needs one more answer (inline question, e.g. "How many years have you lived in the UK?"). Optional single tiny AI call for a two-sentence "what this means for you" summary, cached per student + programme. Personal data never enters the shared cache.

### Speed and cost plumbing

- `AbortSignal` through `CoreApi.finder.detail`: leaving the page stops all work.
- Optional hover prefetch of **official pages only** (no AI, no BP — BP traffic stays click-only), after a 300 ms dwell; makes layer 3 start warm.
- Per-stage progress ("reading the official page…") instead of one spinner; skeletons per section.
- Log per open: pages fetched, searches, tokens, ms, $; hard ceiling per open.

## Profile additions (asked once, or inline when a verdict needs them)

Nationalities (can be more than one), residence country + years there, diploma type expanded beyond IB/AP/US (A-levels, Abitur, Bachiller + Saber 11, Baccalauréat…), diploma country, exam year, subjects (IB HL/SL, AP list), predicted/final grades, English test + score (and other language certificates), intended intake year, prior degree (affects NL/IE fees), budget band.

## Targets

| Metric | Now | Target |
|---|---|---|
| First useful view after click | 8–18 s | ≤ 100 ms (layers 0–1) |
| Portal data shown | — | ≤ 2 s |
| Official facts Verified, p50 / p95 | 8–18 s / > 25 s | ≤ 5 s / ≤ 12 s |
| Cost per opened programme | ≈ $0.04–0.075 | ≤ $0.003 |
| Cost per unopened programme | $0 (OpenRouter path) | $0 |
| Opened programmes with ≥ 3 Verified facts | unmeasured | ≥ 70% |
| Wrong eligibility claims in eval set | unmeasured | 0 (unknown is allowed, wrong is not) |

## Tasks

- [x] **W0.1** Contracts: `Fact` with `status`, `candidates` (for Conflicting), official link on Not published; `Money {amount, currency, forStatus}`; `ProgrammeDetail` sections (fees by status, deadlines by intake, route, requirements by diploma, language tests, visa); `PersonalVerdict`; profile additions; `signal` on `finder.detail`.
- [x] **W0.3** Quick fixes: self-grounding hole, page cache (F1), `allowedDomains` (F9), cancel on leave.
- [x] **W2.D** `CountryRules` table + anabin snapshot importer + yearly refresh script, for every country in coverage order: DE → NL, UK, IE, SE, FI → FR, ES, IT → US, CA, AU → rest of BP countries with route + visa basics. Each rule cited. Human spot-check per country. — partial: 20 countries are in (`src/core/rules/*`, incl. AT, CH, DK, NO, BE, PL, CZ, PT); the remaining BP countries (route + visa basics) are not.
- [x] **W2.D** Profile additions in onboarding (minimal) + inline "one more answer" questions.
- [x] **W3.B** Detail rebuild: layers 0–4, crawler-first page finding, streamed extraction, Conflicting resolution, per-programme shared cache, per-stage UI.
- [x] **W4.2** Detail evals: fixed set of programmes per country × student personas (IB Colombian, US AP, EU national, non-EU A-levels…) with hand-checked answers; gate on 0 wrong eligibility claims. — `eval:detail` runs 39 cases / 203 verdicts on recorded pages and fails on a wrong claim; it gates `pr.yml`. Live gap: FR/AU official sites are JS front-ends, so 4 of 8 opens had ≥3 Verified facts.

## Honest limits

- Some universities don't publish fees or deadlines clearly; those stay "Not published" with the link.
- Recognition outside Germany/Italy/Spain is institution-assessed; the best we can say is "usually accepted — confirm with the university" with the source.
- Rules change yearly; every rule carries its year and the app shows when the year is out of date.
