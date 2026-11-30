Data collection complete. Findings:

## 1. Bachelorsportal (Studyportals) — verified live, 2026-11-30

**Access:** entire domain is behind Cloudflare. Plain HTTP → `403` + "Attention Required | Cloudflare" for `/`, `/countries`, `/search/bachelor/`, `/studies/...`, and even `/sitemaps/*.xml` (verified with curl, browser UA). Only `robots.txt` is reachable. Inside a real browser tab every fetch works, including `fetch("/sitemaps/search.xml")`. → **hidden Tauri webview is mandatory; no server-side/curl path exists.**

**robots.txt** (`https://www.bachelorsportal.com/robots.txt`): `User-agent: *` → `Allow: /`, `Disallow: /search/*?kw` (only the keyword-query form), `/Admin/`, `/cdn-cgi/`, `/gsi/`, `*.map`. Sitemap advertised. → path-based `/search/bachelor/<facet>` crawling is not disallowed.

**Coverage (from `/countries`, 120 country pages, 124,363 programmes):**
US 69,807 · UK 21,184 · Canada 6,772 · Australia 6,239 · Ireland 1,758 · Malaysia 1,632 · South Africa 1,279 · Turkey 1,145 · India 1,118 · Malta 1,059 · UAE 661 · China 652 · **Netherlands 619** · **Spain 589** · **Germany 530** · Hong Kong 480 · Pakistan 478 · **France 389** · Singapore 372 · **Italy 317** · Thailand 261 · Hungary 235 · Poland 231 · South Korea 200 · **Finland 191** · UK-adjacent/N. Cyprus 197 · **Sweden 90** · Japan 109 · Mexico 59 · Brazil 4 · Argentina 5 · Peru 5 · Costa Rica 2.
*(Search-page counts run ~5-10% lower than country-page counts: `/search/bachelor/germany` = 495 vs 530, `/netherlands` = 558 vs 619 — likely online/featured listings excluded in search.)*

**Structural assets (all inside the webview):**
| Resource | Content |
|---|---|
| `/sitemaps/search.xml` | 5,208 canonical search URLs: 418 two-segment (country **or** discipline), 4,789 three-segment (country/region) |
| `/sitemaps/countries.xml` | 121 entries → `/countries/<id>/<slug>.html` (stable numeric ID) |
| `/sitemaps/universities.xml` | **6,413** universities → `/universities/<id>/<slug>.html` |
| `/sitemaps/studies/studies-part-0..5.xml` | 6 × 20,000 = **120,000 programme URLs**, stable ID `/studies/<id>/<slug>.html` |

**Filters — important limitation:** the UI exposes Field of Study, Location, University, Tuition Fee, Duration, Format, Attendance, Degree Type, Special Programme, but they are **not URL-encodable**. Tested `?tuition_fee_max=2000&tuition_fee_currency=EUR`, `?disciplines=…`, `?format=online`, `?attendance=on-campus`, `?language=english`, `?duration=3-years` → all ignored (count and DOM unchanged). `/search/bachelor/germany/computer-science-it` **redirects to `/search/bachelor/germany`**. Even the filter panel's discipline links drop the country (`/search/bachelor/engineering-technology`). Only path facets exist: `online`, `part-time`, `affordable`, `2-years|3-years|4-years`, 15 discipline slugs, country, sub-region. → **combined filtering must be driven by clicking inside the webview, not by constructing URLs.** No XHR/JSON API: pages are server-rendered (no `__NEXT_DATA__`, no `application/json` script tags; one JSON-LD `@graph` = WebPage/ItemList/BreadcrumbList only, **no schema.org Course**). Programme detail = DOM parse.

**Programme-page extraction is clean** (verified `/studies/12950/criminology.html`): degree type + `B.A.`/`B.Sc.`, title, university (linked), `Tuition fee 289,068 SEK / year`, `Duration 3 years`, `Apply date Jun 2027`, `Start date Oct 2027`, `Campus location Colchester, United Kingdom`, `Taught in English`.
⚠️ **Tuition is geo-localized**: my Swedish-IP session shows SEK for every programme. Currency/locale must be pinned (currency switcher cookie) or amounts stored with the observed currency tag.

## 2. Country → primary source

S = ≤0.5 day · M = 1-2 days · L = 3+ days. "BP" = Bachelorsportal webview.

| Country | Primary source | Access | API / data URL | Coverage | Effort |
|---|---|---|---|---|---|
| **Global fallback** | Bachelorsportal | Cloudflare-gated webview, DOM parse | `sitemaps/*.xml` + `/studies/<id>/…` | 124,363 programmes / 120 countries | M (one engine) |
| US | **BP** primary; College Scorecard for institution facts | JSON REST, free key | `https://api.data.gov/ed/collegescorecard/v1/schools.json?api_key=…` (200 OK w/ DEMO_KEY) | BP 69,807 programmes; Scorecard ~6k institutions, **no programme names** | S |
| UK | **BP** primary; Discover Uni to verify/expand | **Undocumented but open JSON** (FastAPI, no key) | `POST https://search-api-v2-prod-hxhpghhdg3dqdhft.uksouth-01.azurewebsites.net/api/v2/search/` → all **30,570** course IDs/463 institutions; then `POST /api/v2/search/courses/ {"courseIds":[…]}` → name, subjects, length, mode, placement/sandwich/abroad, location. `/openapi.json` + `/api/v2/institutions` also open | 30,570 UK courses; no tuition | S |
| Germany | **DAAD International Programmes API** primary; BP secondary | JSON, but **WAF blocks curl (403)** — works from a real browser | `https://www2.daad.de/deutschland/studienangebote/international-programmes/api/solr/en/search.json?q=&limit=50&offset=0&degree[]=2` (returns `courses[]` w/ id, courseName, academy, city, languages, tuitionFees, programmeDuration, dates) | DAAD international bachelor's (~1k); BP 530 English-taught | M |
| Germany (German-taught) | ~~Hochschulkompass~~ **offline** | — | `hochschulkompass.de` currently returns: *"Aufgrund einer aktuellen Sicherheitslücke haben wir die Website … temporär deaktiviert"* (also 503 via curl) | — | blocked |
| Netherlands | **BP** primary (English-taught + tuition, 619); Studiekeuze123 as completeness/verification layer | sitemap + HTML (no API) | `https://www.studiekeuze123.nl/sitemap/sitemap-programs.xml` = **4,431** URLs (incl. `/Deeltijd` variants → ~2,200 programmes) | all accredited programmes incl. Dutch-taught | M |
| Finland | **Studyinfo Konfo API** primary (beats BP) | **Open JSON, free** | `https://opintopolku.fi/konfo-backend/external/search/koulutukset?lng=en&page=1&size=100` → `total: 7498` (all levels), hits include `nimi{fi,sv,en}`, koodiUri, kuvaus; filters `koulutustyppi/opetuskieli/sijainti` (400 "Hakusana on liian lyhyt" = needs keyword min-length; swagger at `/konfo-backend/swagger-ui/index.html`) | ~7.5k koulutukset, full national register | S |
| France | **Parcoursup cartographie** primary (beats BP's 389) | Opendatasoft v2.1, free CSV/JSON | `https://data.education.gouv.fr/api/explore/v2.1/catalog/datasets/fr-esr-cartographie_formations_parcoursup/{records,exports/csv}` — **25,793 formations for 2026** (2025: 25,827); fields incl. `etab_nom`, `etab_uai`, `libelle`(nm), `fl`, `app`, `int`, `amg`, `region`, `code_formation` | full national formation map | S |
| Australia | **CRICOS register CSV** primary | plain CSV, **no key, no block** | `https://data.gov.au/data/dataset/e5ae7059-…/resource/48cacf69-…/download/cricos-courses.csv` (7.1 MB, **25,634 rows**; fields: provider code, course code, course name, ASCED broad/narrow/detailed fields, **Course Level** (AQF), language, duration weeks, tuition fee, estimated total cost, Expired). Companion: `cricos-institutions.csv`, `cricos-locations.csv`, `cricos-course-locations.csv`; package API `https://data.gov.au/data/api/3/action/package_show?id=cricos` | complete visa-register course list | S |
| Italy | **BP** primary (317) | — | `universitaly.it` is a Nuxt SPA: `/en/cerca-corsi` renders "no results" headless, `/api/v1/corsi` 404; `dati-ustat.mur.gov.it` CKAN has **no course-level dataset** (only stats/AFAM/personale); `anagrafe.miur.it` does not resolve | national registry only via HTML/SPA | L |
| Spain | **BP** primary (589); RUCT enrichment | HTML (Struts, no API) | `https://www.educacion.gob.es/ruct/consultaestudios?actual=estudios` (200; routes `consultaestudios/consultauniversidades/consultacentros`) | full official título register | M-L |
| Ireland | **BP** primary (1,758); CAO for points/offers | HTML | `https://www.cao.ie/index.php?page=coursefinder` (200); Qualifax blocks (`403` on `/` and `/sitemap.xml`) | BP already near-complete for IE | M |
| Sweden | **BP** only (90 English-taught) | — | `universityadmissions.se/sitemap.xml` = 1.9 KB (no course pages); `/intl/api/search` 404; antagning.se is a thin search page, no API | no structured national course feed found | S |
| Canada | **BP** (6,772) | — | EduCanada `programs-programmes` = HTML only, no national register | BP is the best available | S |
| Japan | **BP** (109) | — | `studyinjapan.go.jp/en/search-school/` 301→HTML | MEXT/JASSO no open API | L |
| South Korea | **BP** (200) | — | `studyinkorea.go.kr` JS/redirect, no public API found | L |
| India / China / Turkey / UAE / Malaysia etc. | **BP** | — | BP 478-6,239 each | S |

**Latin America (later, as agreed).** BP is effectively unusable there: AR 5, BR 4, MX 59, PE 5, CR 2 — **Colombia, Chile, Ecuador, Uruguay, Bolivia, Venezuela, Paraguay absent entirely.**
- **Colombia SNIES** — `https://hecaa.mineducacion.gov.co/consultaspublicas/programas` (200, HTML); `datos.gov.co` Socrata API reachable (`/api/catalog/v1?q=SNIES` → 200) but datasets are **per-institution** ("UCEVA Participantes reporte SNIES", id `dxq5-s8zz`), no consolidated programme register → M-L.
- **Brazil e-MEC** — `emec.mec.gov.br` **403**; `dadosabertos.mec.gov.br` CKAN **403**; needs webview → L.
- **Mexico** — `gob.mx/sep` 200 but `dgesu.ses.sep.gob.mx` and `riee.sep.gob.mx` **do not resolve** (dead) → national programme data effectively unavailable → L.
- **Chile mifuturo** — `https://www.mifuturo.cl/buscador-de-carreras/` 200 HTML (SENCE/MINEDUC career searcher) → M.
- **Argentina** — `argentina.gob.ar/educacion/carreras` 404; only SIU per-university → L.

## 3. Implications for the plan
1. **Two ingestion classes:** (a) *webview-scrape* (BP only) and (b) *direct HTTP/CSV/JSON* (AU, FR, FI, UK-DU, US-SC, NL, DAAD-via-webview-or-browser-TLS). Only BP needs the hidden webview; everything else can run in Rust/reqwest — cheaper and far more reliable.
2. **BP enumeration is solved offline-ish**: 6 sitemap files give 120,000 programme IDs + 6,413 university IDs + 5,208 facet pages. Crawl = sequential page fetches inside the webview, no search UI automation needed *unless* combinable filters are required — and they aren't URL-addressable, so any "filter by country AND discipline AND tuition" must be either (i) post-filtered locally on parsed fields, or (ii) driven by clicking. **Recommend local post-filtering** on the parsed schema (`country, region, city, university_id, discipline[], degree, duration_years, tuition{amount,currency,period}, language, attendance, format, start/apply_date`).
3. **Currency pinning** is a hard requirement: same programme reports 289,068 SEK here vs its GBP fee; store `{amount, currency}` and never mix.
4. **DAAD is a curl-403/WAF case** — must issue the call from the webview (or a TLS-fingerprint-matching client); treat like BP for transport, but it returns clean JSON.
5. **Hochschulkompass is down today** (security incident, official notice on the site) — do not design German-language bachelor coverage on it; DAAD international programmes + BP 530 are the current German floor.
6. **Cheapest high-value wins** in order: FR (1 dataset, 25.8k formations), AU (1 CSV, 25.6k courses), FI (1 JSON API, 7.5k), UK Discover Uni (2 POSTs, 30.6k courses + official subject taxonomy), US Scorecard (institution facts). All four/five are auth-free except Scorecard's free key.
7. **Keep BP as the spine** (it is the only *international-student-facing* source with tuition + language + attendance across 120 countries), and use national feeds as **verification/enrichment** with the plan's existing Verified / Not published / Conflicting fact states — the national registers are authoritative for existence, BP for international-facing detail.