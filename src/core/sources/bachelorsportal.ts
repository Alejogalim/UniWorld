/**
 * Bachelorsportal source adapter (plan W1.B).
 *
 * Listings come from the site's own JSON search API (`POST /api/search/programmes`), which answers
 * plain HTTPS with 20 rows per page. Rules agreed 2026-11-30:
 * - only a student's search triggers it (no background indexing);
 * - every filter the API supports is sent (level, country/region, discipline, degree type);
 * - the first page is delivered through `onRow` at once, further pages follow at the transport's
 *   1 request/s pacing, up to 5 pages / 100 rows per query;
 * - more matches than that → `truncated: true` so the UI suggests narrowing;
 * - listings are cached for 7 days; a hit makes no network call;
 * - BP's `isFeatured` order is ignored (ranking is ours);
 * - tuition is normalised to EUR with BP's own rate table, original amount kept in `asShown`.
 *
 * Programme pages are Cloudflare-gated and go through the hidden webview, 2 s per page; JSON-LD
 * `Course` is parsed first and the Highlights block is the fallback.
 *
 * API facet inventory (checked 2026-11-30): `lv` level, `ci` country, `rg` region (continent),
 * `di` discipline, `dg` degree type, `dur` duration months, `at` attendance, `de` pace,
 * `ef` educational form, `ae` sub-country area, `sps` special programme. There is no server-side
 * tuition filter (`tr` only offers "affordable"), so free-only is applied locally on
 * `tuition.amount === 0`; the API has no language facet either. `dur`, `at`, `de`, `ef`, `ae` and
 * `sps` do not map to anything in `ProgrammeQuery`, so they are not sent.
 */
import type {
  FetchPort,
  Money,
  ProgrammeQuery,
  ProgrammeRow,
  Scope,
  SourceAdapter,
  SourceListResult,
} from '../contracts';
import {
  MemorySourceCache,
  hashString,
  isFresh,
  sqliteSourceCache,
  stableKey,
  type SourceCache,
} from './cache';
import {
  CONTINENT_REGION_IDS,
  cityFromLocation,
  countryCodeFromLocation,
  countryCodeFromName,
  countryCodesForContinent,
  regionIdForContinent,
} from './countries';
import { disciplineLabels, matchDegreeTypes, matchDisciplines } from './disciplines';
import { createRatesProvider, toEur, type Rates, type RatesProvider } from './rates';

export const BP_SOURCE = 'bachelorsportal' as const;
export const BP_CREDIT = 'Programme data from Bachelorsportal';
export const BP_SEARCH_URL = 'https://omnisearch.bachelorsportal.com/api/search/programmes';
export const BP_PAGE_SIZE = 20;
export const BP_MAX_PAGES = 5;
export const BP_MAX_ROWS = BP_MAX_PAGES * BP_PAGE_SIZE; // 100

const PORTAL_MAP = {
  master: 'https://www.mastersportal.com',
  bachelor: 'https://www.bachelorsportal.com',
  phd: 'https://www.phdportal.com',
  short: 'https://www.shortcoursesportal.com',
  distance_learning: 'https://www.distancelearningportal.com',
} as const;

// ---------------------------------------------------------------- API shapes

export interface BpFacet {
  [value: string]: number;
}

export interface BpTuition {
  amount?: number;
  discountedAmount?: number;
  period?: string;
  currency?: string;
}

export interface BpStandardFact {
  value?: string;
  items?: string[];
}

export interface BpRow {
  id?: string | number;
  url?: string;
  title?: string;
  organisationName?: string;
  organisationId?: number;
  locations?: string[];
  tuition?: BpTuition | null;
  duration?: string;
  standardFacts?: BpStandardFact[];
  highlightedFacts?: BpStandardFact[];
  isFeatured?: boolean;
}

export interface BpSearchResponse {
  results?: BpRow[];
  totalResultsCount?: number;
  pagesCount?: number;
  filtersFacets?: Record<string, BpFacet>;
  breadcrumbs?: Array<{ name?: string; key?: string }>;
}

export interface BpSearchFilter {
  type: string;
  isIndexable: boolean;
  values: string[];
}

// ---------------------------------------------------------------- filters

function scopeFilters(scope: Scope): BpSearchFilter[] {
  if (scope.kind === 'countries') {
    const codes = [...new Set(scope.codes.map((c) => c.toUpperCase()).filter(Boolean))].sort();
    return codes.length > 0 ? [{ type: 'ci', isIndexable: true, values: codes }] : [];
  }
  if (scope.kind === 'continent') {
    // All six continents map to an `rg` id, so this is the normal path.
    const region = regionIdForContinent(scope.continent);
    if (region) return [{ type: 'rg', isIndexable: true, values: [region] }];
    // Defensive fallback (an unmapped continent would query its country codes instead).
    const codes = countryCodesForContinent(scope.continent);
    return codes.length > 0 ? [{ type: 'ci', isIndexable: true, values: codes }] : [];
  }
  return [];
}

/** Builds the API filter list; exported so tests pin the exact request shape. */
export function buildSearchFilters(query: ProgrammeQuery): BpSearchFilter[] {
  const filters: BpSearchFilter[] = [];
  const disciplines = matchDisciplines(query.fieldOfStudy);
  // Education level is always bachelor: this adapter is the bachelor portal.
  const degrees = matchDegreeTypes(query.degreeKeywords);
  if (disciplines.length > 0) filters.push({ type: 'di', isIndexable: true, values: disciplines });
  filters.push({ type: 'lv', isIndexable: true, values: ['bachelor'] });
  filters.push(...scopeFilters(query.scope));
  if (degrees.length > 0) filters.push({ type: 'dg', isIndexable: true, values: degrees });
  return filters;
}

export function searchBody(query: ProgrammeQuery, offset: number): string {
  return JSON.stringify({
    filters: buildSearchFilters(query),
    resultOffset: offset,
    portalMap: PORTAL_MAP,
  });
}

/** Cache identity: only what changes the network request. `freeOnly`/languages are local. */
export function queryCacheHash(query: ProgrammeQuery): string {
  return hashString(
    stableKey({
      scope:
        query.scope.kind === 'countries'
          ? { kind: 'countries', codes: [...new Set(query.scope.codes.map((c) => c.toUpperCase()))].sort() }
          : query.scope.kind === 'continent'
            ? { kind: 'continent', continent: query.scope.continent }
            : { kind: 'global' },
      disciplines: matchDisciplines(query.fieldOfStudy).sort((a, b) => Number(a) - Number(b)),
      degrees: matchDegreeTypes(query.degreeKeywords),
    }),
  );
}

// ---------------------------------------------------------------- row mapping

const PERIODS: Record<string, Money['period']> = {
  year: 'year',
  'academic year': 'year',
  semester: 'semester',
  month: 'month',
  credit: 'credit',
  module: 'total',
  full: 'total',
  total: 'total',
};

export function moneyPeriod(period: string | undefined): Money['period'] {
  if (!period) return 'year';
  return PERIODS[period.toLowerCase()] ?? 'year';
}

/** "3½ years" → 42, "18 months" → 18, "2 years 6 months" → 30. */
export function parseDurationMonths(duration: string | undefined): number | undefined {
  if (!duration) return undefined;
  const text = duration.toLowerCase().replace(/½/g, '.5');
  let months = 0;
  const years = /(\d+(?:\.\d+)?)\s*(?:years?|yrs?|y)\b/.exec(text);
  const monthPart = /(\d+(?:\.\d+)?)\s*(?:months?|mos?)\b/.exec(text);
  if (years) months += Math.round(Number(years[1]) * 12);
  if (monthPart) months += Math.round(Number(monthPart[1]));
  return months > 0 ? months : undefined;
}

const LANGUAGE_CODES: Record<string, string> = {
  english: 'en',
  german: 'de',
  french: 'fr',
  spanish: 'es',
  italian: 'it',
  dutch: 'nl',
  portuguese: 'pt',
  russian: 'ru',
  polish: 'pl',
  turkish: 'tr',
  swedish: 'sv',
  norwegian: 'no',
  danish: 'da',
  finnish: 'fi',
  greek: 'el',
  czech: 'cs',
  hungarian: 'hu',
  romanian: 'ro',
  ukrainian: 'uk',
  arabic: 'ar',
  chinese: 'zh',
  japanese: 'ja',
  korean: 'ko',
};

export function languageCode(name: string): string | undefined {
  return LANGUAGE_CODES[name.trim().toLowerCase()];
}

function factItems(row: BpRow): string[] {
  const out: string[] = [];
  for (const fact of [...(row.standardFacts ?? []), ...(row.highlightedFacts ?? [])]) {
    for (const item of fact.items ?? []) out.push(item);
    if (fact.value) out.push(fact.value);
  }
  return out.map((s) => s.trim()).filter(Boolean);
}

const DEGREE_RE = /^(B\.?[A-Za-z]{1,6}\.?|LL\.?B\.?|BBA|BEng|BSc|BA)$/;

export function degreeFromFacts(row: BpRow): string | undefined {
  for (const item of factItems(row)) {
    if (DEGREE_RE.test(item)) return item;
    if (/^bachelor\s+of\b/i.test(item)) return item;
  }
  return undefined;
}

export function attendanceFromFacts(row: BpRow): ProgrammeRow['attendance'] {
  for (const item of factItems(row)) {
    const lower = item.toLowerCase();
    if (/on[- ]?campus|face[- ]?to[- ]?face|in[- ]person/.test(lower)) return 'on_campus';
    if (/^online$|distance|remote/.test(lower)) return 'online';
    if (/blended|hybrid/.test(lower)) return 'blended';
  }
  return undefined;
}

export function paceFromFacts(row: BpRow): ProgrammeRow['pace'] {
  for (const item of factItems(row)) {
    const lower = item.toLowerCase();
    if (/part[- ]?time/.test(lower)) return 'part_time';
    if (/full[- ]?time/.test(lower)) return 'full_time';
  }
  return undefined;
}

export function languagesFromFacts(row: BpRow): string[] | undefined {
  const codes = new Set<string>();
  for (const item of factItems(row)) {
    const code = languageCode(item);
    if (code) codes.add(code);
  }
  return codes.size > 0 ? [...codes] : undefined;
}

export function formatAsShown(amount: number, currency: string): string {
  return `${Number(amount.toFixed(2))} ${currency.toUpperCase()}`;
}

export interface RowContext {
  countryCode?: string; // set when the query names exactly one country
  fields: string[];
  fetchedAt: string;
  rates: Rates | null;
}

export function mapBpRow(raw: BpRow, ctx: RowContext): ProgrammeRow | null {
  const id = raw.id === undefined || raw.id === null ? '' : String(raw.id);
  if (!id || !raw.url) return null;
  const location = raw.locations?.[0];
  const countryCode = ctx.countryCode ?? countryCodeFromLocation(location) ?? '';
  if (!countryCode) return null; // a programme without a usable country cannot be ranked

  let tuition: (Money & { asShown: string }) | undefined;
  if (raw.tuition && typeof raw.tuition.amount === 'number') {
    const currency = (raw.tuition.currency ?? 'EUR').toUpperCase();
    const amount = raw.tuition.amount;
    const eur = toEur(amount, currency, ctx.rates);
    tuition =
      eur === null
        ? {
            amount,
            currency,
            period: moneyPeriod(raw.tuition.period),
            asShown: formatAsShown(amount, currency),
          }
        : {
            amount: Number(eur.toFixed(2)),
            currency: 'EUR',
            period: moneyPeriod(raw.tuition.period),
            asShown: formatAsShown(amount, currency),
          };
  }

  return {
    source: BP_SOURCE,
    sourceKey: id,
    sourceUrl: raw.url,
    title: raw.title ?? '',
    degree: degreeFromFacts(raw),
    university: { name: raw.organisationName ?? '' },
    countryCode: countryCode.toUpperCase(),
    city: cityFromLocation(location),
    fields: ctx.fields,
    tuition,
    durationMonths: parseDurationMonths(raw.duration),
    languages: languagesFromFacts(raw),
    attendance: attendanceFromFacts(raw),
    pace: paceFromFacts(raw),
    fetchedAt: ctx.fetchedAt,
  };
}

// ---------------------------------------------------------------- adapter

export interface BachelorsportalOptions {
  cache?: SourceCache;
  rates?: RatesProvider;
  now?: () => number;
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
}

export function createBachelorsportalAdapter(options: BachelorsportalOptions = {}): SourceAdapter {
  const cache = options.cache ?? new MemorySourceCache();
  const ratesProvider = options.rates ?? createRatesProvider();
  const now = options.now ?? Date.now;

  return {
    id: BP_SOURCE,
    countries: 'all',
    credit: BP_CREDIT,

    async list(query, fetch, opts = {}): Promise<SourceListResult> {
      const signal = opts.signal;
      throwIfAborted(signal);
      const fields = disciplineLabels(matchDisciplines(query.fieldOfStudy));
      const hash = queryCacheHash(query);
      const nowIso = new Date(now()).toISOString();

      const cached = await cache.get(BP_SOURCE, hash);
      if (cached && isFresh(cached.fetchedAt, now()) ) {
        const rows = applyLocalFilters(cached.rows, query);
        for (const row of rows) opts.onRow?.(row);
        return { rows, total: query.freeOnly ? rows.length : cached.total, truncated: cached.total > cached.rows.length };
      }

      const singleCountry =
        query.scope.kind === 'countries' && query.scope.codes.length === 1
          ? query.scope.codes[0].toUpperCase()
          : undefined;
      const ctx: RowContext = {
        countryCode: singleCountry,
        fields,
        fetchedAt: nowIso,
        rates: null,
      };
      try {
        ctx.rates = await ratesProvider.get(fetch, signal);
      } catch (error) {
        if (signal?.aborted) throw error;
        ctx.rates = null; // keep original currency rather than failing the whole search
      }

      const rows: ProgrammeRow[] = [];
      const seen = new Set<string>();
      let sourceTotal = 0;
      let fetchedCount = 0;
      let offset = 0;

      for (let page = 0; page < BP_MAX_PAGES && rows.length < BP_MAX_ROWS; page += 1) {
        throwIfAborted(signal);
        const response = await fetch.http(BP_SEARCH_URL, {
          method: 'POST',
          headers: { accept: 'application/json', 'content-type': 'application/json' },
          body: searchBody(query, offset),
          signal,
        });
        if (response.status !== 200) {
          throw new Error(`Bachelorsportal search failed (${response.status})`);
        }
        let payload: BpSearchResponse;
        try {
          payload = JSON.parse(response.text) as BpSearchResponse;
        } catch {
          throw new Error('Bachelorsportal search returned invalid JSON');
        }
        const results = Array.isArray(payload.results) ? payload.results : [];
        if (typeof payload.totalResultsCount === 'number') {
          sourceTotal = Math.max(sourceTotal, payload.totalResultsCount);
        }
        for (const raw of results) {
          if (rows.length >= BP_MAX_ROWS) break;
          fetchedCount += 1;
          const mapped = mapBpRow(raw, ctx);
          if (!mapped || seen.has(mapped.sourceKey)) continue;
          seen.add(mapped.sourceKey);
          rows.push(mapped);
          // The cache keeps every row (its key has no `freeOnly`), but a streamed row must obey
          // the same local filter as the final list, so the UI never shows a paid programme in a
          // free-only search.
          if (acceptRow(mapped, query)) opts.onRow?.(mapped);
        }
        if (results.length < BP_PAGE_SIZE) break;
        offset += BP_PAGE_SIZE;
      }

      if (sourceTotal === 0) sourceTotal = fetchedCount;
      await cache.put(BP_SOURCE, hash, {
        rows,
        total: sourceTotal,
        fetchedAt: nowIso,
      });

      const visible = applyLocalFilters(rows, query);
      return {
        rows: visible,
        total: query.freeOnly ? visible.length : sourceTotal,
        truncated: sourceTotal > fetchedCount,
      };
    },
  };
}

/** Free-only is the one Finder filter the API cannot express; it is applied to cached rows and
 * to rows streamed through `onRow`. */
function acceptRow(row: ProgrammeRow, query: ProgrammeQuery): boolean {
  return !query.freeOnly || (row.tuition !== undefined && row.tuition.amount === 0);
}

function applyLocalFilters(rows: ProgrammeRow[], query: ProgrammeQuery): ProgrammeRow[] {
  if (!query.freeOnly) return rows;
  return rows.filter((row) => acceptRow(row, query));
}

/**
 * Default adapter for the app: the 7-day SQLite cache, the live rate table and the current clock.
 * `createBachelorsportalAdapter()` keeps the in-memory cache so tests never touch the database.
 */
export const bachelorsportal: SourceAdapter = createBachelorsportalAdapter({ cache: sqliteSourceCache });

// ---------------------------------------------------------------- programme page

export const BP_PROGRAMME_SCRIPT = `async function () {
  function text(el) { return ((el && (el.innerText || el.textContent)) || '').trim().replace(/\\s+/g, ' '); }
  var jsonLd = [];
  Array.prototype.slice.call(document.querySelectorAll('script[type="application/ld+json"]')).forEach(function (s) {
    try { jsonLd.push(JSON.parse(s.textContent)); } catch (e) {}
  });
  var facts = [];
  Array.prototype.slice.call(document.querySelectorAll('#QuickFacts .QuickFactComponent')).forEach(function (c) {
    var label = text(c.querySelector('.Label'));
    var valueEl = c.querySelector('.Value');
    var moneyEl = c.querySelector('[data-amount]');
    if (!label || !valueEl) return;
    facts.push({
      label: label,
      value: text(valueEl).slice(0, 300),
      amount: moneyEl ? Number(moneyEl.getAttribute('data-amount')) : null,
      currency: moneyEl ? moneyEl.getAttribute('data-currency') : null,
      period: moneyEl ? moneyEl.getAttribute('data-period') : null
    });
  });
  var breadcrumbs = [];
  Array.prototype.slice.call(document.querySelectorAll('[class*=Breadcrumb] a, nav[aria-label*=readcrumb] a')).forEach(function (a) {
    var t = text(a);
    if (t) breadcrumbs.push(t);
  });
  return { href: location.href, title: document.title, jsonLd: jsonLd, facts: facts, breadcrumbs: breadcrumbs };
}`;

export interface BpQuickFact {
  label: string;
  value: string;
  amount?: number | null;
  currency?: string | null;
  period?: string | null;
}

export interface BpProgrammePage {
  href?: string;
  title?: string;
  jsonLd?: unknown[];
  facts?: BpQuickFact[];
  breadcrumbs?: string[];
}

interface JsonLdCourse {
  '@type'?: string | string[];
  name?: string;
  url?: string;
  educationalCredentialAwarded?: string;
  timeRequired?: string;
  provider?: {
    name?: string;
    url?: string;
    location?: { addressLocality?: string; addressCountry?: string };
  };
  offers?: unknown;
  hasCourseInstance?: unknown;
  mainEntity?: unknown;
}

function hasType(value: unknown, type: string): boolean {
  if (!value || typeof value !== 'object' || !('@type' in value)) return false;
  const t = value['@type'];
  return t === type || (Array.isArray(t) && t.includes(type));
}

/** Depth-first search for the first JSON-LD object of a type. */
export function findJsonLd<T>(value: unknown, type: string, depth = 0): T | undefined {
  if (!value || typeof value !== 'object' || depth > 8) return undefined;
  if (hasType(value, type)) return value as T;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findJsonLd<T>(item, type, depth + 1);
      if (found) return found;
    }
    return undefined;
  }
  for (const child of Object.values(value)) {
    const found = findJsonLd<T>(child, type, depth + 1);
    if (found) return found;
  }
  return undefined;
}

export function iso8601Months(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const match = /^P(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)D)?$/i.exec(value.trim());
  if (!match) return undefined;
  const years = Number(match[1] ?? 0);
  const months = Number(match[2] ?? 0);
  const days = Number(match[3] ?? 0);
  const total = years * 12 + months + Math.round(days / 30);
  return total > 0 ? total : undefined;
}

function factValue(facts: BpQuickFact[], label: RegExp): BpQuickFact | undefined {
  return facts.find((f) => label.test(f.label));
}

/** BP's responsive Highlights block duplicates labels and appends "Unknown"; drop that noise. */
function cleanFactText(value: string | undefined): string | undefined {
  const cleaned = value?.replace(/\s+Unknown$/i, '').trim();
  return cleaned ? cleaned : undefined;
}

const CONTINENT_NAMES = new Set(Object.keys(CONTINENT_REGION_IDS));

function sourceKeyFromUrl(url: string): string {
  const match = /\/studies\/(\d+)\//.exec(url);
  return match ? match[1] : url;
}

export function mapProgrammePage(
  page: BpProgrammePage,
  fallbackUrl: string,
  fetchedAt = new Date().toISOString(),
): ProgrammeRow {
  const href = page.href || fallbackUrl;
  const facts = page.facts ?? [];
  // Browser-title suffix is BP's, not part of the university name.
  const pageTitle = (page.title ?? '').replace(/\s*\|\s*Bachelorsportal.*$/i, '');
  const course = (page.jsonLd ?? [])
    .map((doc) => findJsonLd<JsonLdCourse>(doc, 'Course'))
    .find((c): c is JsonLdCourse => c !== undefined);

  const provider = course?.provider;
  const rawInstances = course?.hasCourseInstance;
  const instances = Array.isArray(rawInstances)
    ? rawInstances
    : rawInstances && typeof rawInstances === 'object'
      ? [rawInstances]
      : [];
  const instance = instances[0] as Record<string, unknown> | undefined;
  const instanceLocation =
    instance && typeof instance.location === 'object' && instance.location !== null
      ? instance.location
      : undefined;
  const instanceLocationName =
    instanceLocation && 'name' in instanceLocation && typeof instanceLocation.name === 'string'
      ? instanceLocation.name
      : undefined;
  const locationFact = factValue(facts, /campus location|location/i);
  const locationText = instanceLocationName ?? locationFact?.value;

  const rawOffers = course?.offers;
  const offer = Array.isArray(rawOffers) ? rawOffers[0] : rawOffers;
  const offerPrice =
    offer && typeof offer === 'object' && 'price' in offer && typeof offer.price === 'number'
      ? offer.price
      : undefined;
  const offerCurrency =
    offer && typeof offer === 'object' && 'priceCurrency' in offer && typeof offer.priceCurrency === 'string'
      ? offer.priceCurrency
      : undefined;
  const tuitionFact = factValue(facts, /tuition|fee/i);

  let tuition: (Money & { asShown: string }) | undefined;
  if (typeof offerPrice === 'number' && offerCurrency) {
    const currency = offerCurrency.toUpperCase();
    tuition = {
      amount: offerPrice,
      currency,
      period: 'year',
      asShown: formatAsShown(offerPrice, currency),
    };
  } else if (tuitionFact && typeof tuitionFact.amount === 'number' && tuitionFact.currency) {
    const currency = tuitionFact.currency.toUpperCase();
    tuition = {
      amount: tuitionFact.amount,
      currency,
      period: moneyPeriod(tuitionFact.period ?? (/year/i.test(tuitionFact.value) ? 'year' : undefined)),
      asShown: formatAsShown(tuitionFact.amount, currency),
    };
  }

  const durationFact = factValue(facts, /duration/i);
  const durationMonths =
    iso8601Months(course?.timeRequired) ?? parseDurationMonths(durationFact?.value);
  const startFact = factValue(facts, /start date/i);
  const applyFact = factValue(facts, /apply date|deadline/i);
  const taughtFact = factValue(facts, /taught in|language/i);

  const courseMode = typeof instance?.courseMode === 'string' ? instance.courseMode : undefined;
  const attendance: ProgrammeRow['attendance'] = courseMode
    ? /online|remote/i.test(courseMode)
      ? 'online'
      : /blend|hybrid/i.test(courseMode)
        ? 'blended'
        : /onsite|on-campus|in-person/i.test(courseMode)
          ? 'on_campus'
          : undefined
    : undefined;

  const universityName = provider?.name ?? pageTitle.split(' at ')[1] ?? '';
  const countryCode =
    provider?.location?.addressCountry ??
    countryCodeFromLocation(locationText) ??
    '';
  const city = provider?.location?.addressLocality ?? cityFromLocation(locationText);

  // Breadcrumb order is Home > Programmes > All studies > <discipline> > <continent> > <country>.
  // Keep the discipline labels and stop at the first geographic crumb.
  const breadcrumbFields: string[] = [];
  for (const name of page.breadcrumbs ?? []) {
    if (/^(home|programmes?|bachelors?|all studies)$/i.test(name)) continue;
    if (name === universityName || name === city) break;
    if (CONTINENT_NAMES.has(name) || countryCodeFromName(name)) break;
    if (!breadcrumbFields.includes(name)) breadcrumbFields.push(name);
  }

  return {
    source: BP_SOURCE,
    sourceKey: sourceKeyFromUrl(href),
    sourceUrl: href,
    title: course?.name ?? pageTitle.split(' at ')[0] ?? '',
    degree: course?.educationalCredentialAwarded,
    university: {
      name: universityName,
      sourceUrl: provider?.url,
    },
    countryCode: countryCode.toUpperCase(),
    city,
    fields: breadcrumbFields.slice(0, 4),
    tuition,
    durationMonths,
    languages: taughtFact ? [languageCode(taughtFact.value)].filter((x): x is string => Boolean(x)) : undefined,
    attendance,
    startDates: [
      ...new Set(
        [instance?.startDate, cleanFactText(startFact?.value)].filter(
          (x): x is string => typeof x === 'string' && x.length > 0,
        ),
      ),
    ],
    applyDeadlineText: cleanFactText(applyFact?.value),
    fetchedAt,
  };
}

/**
 * Fetches one programme page through the hidden webview (Cloudflare-gated) and returns a
 * `ProgrammeRow`. JSON-LD `Course` wins; the Highlights block is the fallback.
 */
export async function fetchBpProgramme(
  url: string,
  fetch: FetchPort,
  opts: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<ProgrammeRow> {
  throwIfAborted(opts.signal);
  const raw = await fetch.webview(url, BP_PROGRAMME_SCRIPT, {
    signal: opts.signal,
    timeoutMs: opts.timeoutMs ?? 30_000,
  });
  throwIfAborted(opts.signal);
  let page: BpProgrammePage;
  try {
    page = JSON.parse(raw) as BpProgrammePage;
  } catch {
    throw new Error('Bachelorsportal programme page returned invalid JSON');
  }
  return mapProgrammePage(page, url);
}
