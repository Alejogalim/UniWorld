/**
 * DAAD International Programmes source adapter (plan W2.B2, Germany).
 *
 * DAAD's "International Programmes" database is the national list of degree programmes aimed at
 * international students (mostly English-taught), with tuition and teaching languages. German
 * bachelor coverage on Bachelorsportal is 530 rows; DAAD lists 364 bachelor programmes and is the
 * publisher's own register, so it is primary for DE and BP is the second opinion.
 *
 * Endpoint (verified live 2026-11-30 with plain HTTPS, no key):
 * `GET https://www2.daad.de/deutschland/studienangebote/international-programmes/api/solr/en/search.json`
 * `?q=&limit=100&offset=0&degree[]=1`. `degree[]=1` is bachelor (364), `degree[]=2` is master
 * (1,778) — the W0.2 spike's note that `degree[]=2` was bachelor was wrong.
 *
 * Field filter: DAAD exposes nine `subjectGroup` ids; the ISCED-F table maps to them. The ids were
 * read off the courses each group returns:
 * 1 agriculture/forestry/nutrition · 17 social sciences · 56 engineering · 146 art/music/design ·
 * 193 mathematics/natural sciences (ICT lives here too — DAAD has no separate ICT group) ·
 * 255 medicine/health · 273 language and cultural studies · 380 economics/law · 381 teaching degree.
 * `q` is a free-text search over names and subjects that ANDs with the group, so it only ever
 * narrows ("computer science" alone = 254 bachelor rows, 81 inside group 193) — and a headline
 * phrase whose English word never appears in a German programme's name can zero a mapped group
 * ("medicine" inside group 255 = 0, while group 255 alone = 6). It is therefore sent only when no
 * `subjectGroup` maps; with a group, the group alone defines the field and our ranking orders the
 * rows. Bachelorsportal is the second source for DE and covers the remaining recall.
 *
 * Tuition: `tuitionFees` is a display string. "No tuition fees" → 0 EUR; a figure is only stored
 * when the string names a currency (EUR/USD/GBP); the many bare numbers ("19,125") have no
 * published currency and are left undefined rather than guessed. "Tuition varies" is undefined.
 *
 * Licence: the site is © DAAD and publishes no open-data licence (checked 2026-11-30; there is no
 * robots.txt either), so rows are shown with the DAAD credit line and the link back to the DAAD
 * detail page. Redistribution beyond that needs DAAD's permission — a decision for shipping, not
 * for this adapter.
 */
import type { FetchPort, Money, ProgrammeQuery, ProgrammeRow, SourceAdapter } from '../contracts';
import { MemorySourceCache, hashString, sqliteSourceCache, stableKey, type SourceCache } from './cache';
import { daadSubjectGroups, matchIscedf } from './iscedf';
import { languageCode } from './bachelorsportal';
import { createRatesProvider, toEur, type Rates, type RatesProvider } from './rates';
import {
  asShown,
  finish,
  monthsFromDurationText,
  scopeCovers,
  serveCached,
  storeListing,
  throwIfAborted,
} from './shared';

export const DAAD_SOURCE = 'daad' as const;
export const DAAD_CREDIT = 'Programme data from the DAAD International Programmes database';
export const DAAD_URL =
  'https://www2.daad.de/deutschland/studienangebote/international-programmes/api/solr/en/search.json';
export const DAAD_BACHELOR_DEGREE = '1';
export const DAAD_PAGE_SIZE = 20;
export const DAAD_MAX_PAGES = 5;
export const DAAD_MAX_ROWS = 100;
export const DAAD_SITE = 'https://www2.daad.de';

/** `lang[]` ids for the teaching languages the Finder may pass (1 German, 2 English). */
export const DAAD_LANGUAGES: Record<string, string> = { de: '1', en: '2' };

// ---------------------------------------------------------------- API shapes

export interface DaadCourse {
  id?: number | string;
  courseName?: string;
  courseNameShort?: string;
  academy?: string;
  city?: string;
  languages?: string[];
  tuitionFees?: string;
  programmeDuration?: string;
  beginning?: string;
  applicationDeadline?: string;
  subject?: string;
  link?: string;
  isElearning?: boolean;
  isCompleteOnlinePossible?: boolean;
  costString?: string | null;
}

export interface DaadPayload {
  numResults?: number;
  courses?: DaadCourse[];
}

// ---------------------------------------------------------------- query building

export function daadLanguages(query: ProgrammeQuery): string[] {
  const codes: string[] = [];
  for (const language of query.languages ?? []) {
    const code = DAAD_LANGUAGES[language.toLowerCase()];
    if (code && !codes.includes(code)) codes.push(code);
  }
  return codes;
}

export function daadUrl(query: ProgrammeQuery, offset = 0): string {
  const groups = daadSubjectGroups(matchIscedf(query.fieldOfStudy));
  const params = new URLSearchParams({
    limit: String(DAAD_PAGE_SIZE),
    offset: String(offset),
    // URLSearchParams cannot repeat a key, so the `degree[]` / `subjectGroup[]` arrays are appended
    // by hand below.
  });
  // `q` ANDs with `subjectGroup[]` and can zero a mapped group, so it is only used as the field
  // filter when no group maps (see the header).
  const text = query.fieldOfStudy.join(' ').trim();
  if (groups.length === 0 && text) params.set('q', text);
  const languages = daadLanguages(query);
  const extra: string[] = [`degree%5B%5D=${DAAD_BACHELOR_DEGREE}`];
  for (const group of groups) extra.push(`subjectGroup%5B%5D=${encodeURIComponent(group)}`);
  for (const language of languages) extra.push(`lang%5B%5D=${encodeURIComponent(language)}`);
  return `${DAAD_URL}?${params.toString()}&${extra.join('&')}`;
}

export function daadCacheHash(query: ProgrammeQuery): string {
  return hashString(
    stableKey({
      source: DAAD_SOURCE,
      scope:
        query.scope.kind === 'countries'
          ? { kind: 'countries', codes: [...new Set(query.scope.codes.map((c) => c.toUpperCase()))].sort() }
          : query.scope.kind === 'continent'
            ? { kind: 'continent', continent: query.scope.continent }
            : { kind: 'global' },
      fields: matchIscedf(query.fieldOfStudy),
      // Only what the request actually carries: with a group, `q` is not sent.
      q: daadSubjectGroups(matchIscedf(query.fieldOfStudy)).length === 0
        ? query.fieldOfStudy.join(' ').trim()
        : '',
      languages: daadLanguages(query),
    }),
  );
}

// ---------------------------------------------------------------- money

const CURRENCY_TOKENS: Array<[RegExp, string]> = [
  [/€|\beur\b/i, 'EUR'],
  [/us\$|\busd\b|\bdollars?\b/i, 'USD'],
  [/£|\bgbp\b|\bpounds?\b/i, 'GBP'],
  [/\bchf\b/i, 'CHF'],
];

/** DAAD's `tuitionFees` display string → Money, or undefined when it states no usable figure. */
export function parseDaadTuition(
  text: string | undefined,
  rates: Rates | null,
): (Money & { asShown: string }) | undefined {
  const shown = text?.trim();
  if (!shown) return undefined;
  if (/no tuition fees?|keine studiengeb/i.test(shown)) {
    return { amount: 0, currency: 'EUR', period: 'year', asShown: shown };
  }
  const amountMatch = /([0-9][0-9.,]*(?:\.[0-9]{2})?)/.exec(shown);
  if (!amountMatch) return undefined;
  const currency = CURRENCY_TOKENS.find(([pattern]) => pattern.test(shown))?.[1];
  // A bare figure ("19,125") has no published currency; do not guess one.
  if (!currency) return undefined;
  const digits = amountMatch[1];
  // German display uses "." for thousands and "," for decimals ("1.500,00"); the English API is
  // US-style ("1,500.00"). A fee can also arrive as grouped digits with no decimals at all
  // ("1.500 €" = Baden-Württemberg's €1,500 semester fee), which must not read as 1.5.
  const normalized =
    /,\d{2}$/.test(digits) && digits.includes('.')
      ? digits.replace(/\./g, '').replace(',', '.')
      : /^\d{1,3}(\.\d{3})+$/.test(digits)
        ? digits.replace(/\./g, '')
        : /^\d{1,3}(,\d{3})+$/.test(digits)
          ? digits.replace(/,/g, '')
          : digits.includes(',') && !digits.includes('.')
            ? digits.replace(',', '.')
            : digits.replace(/,/g, '');
  const amount = Number(normalized);
  if (!Number.isFinite(amount) || amount <= 0) return undefined;
  const period: Money['period'] = /semester/i.test(shown)
    ? 'semester'
    : /\byear\b|p\.a\.|jährlich|annual/i.test(shown)
      ? 'year'
      : 'total';
  const eur = toEur(amount, currency, rates);
  return eur === null
    ? { amount, currency, period, asShown: shown }
    : { amount: Number(eur.toFixed(2)), currency: 'EUR', period, asShown: shown };
}

// ---------------------------------------------------------------- row mapping

const DEGREE_PATTERNS: Array<[RegExp, string]> = [
  [/\bB\.?\s?Sc\b|\bBSc\b/i, 'B.Sc.'],
  [/\bB\.?\s?A\b|\bBA\b/i, 'B.A.'],
  [/\bB\.?\s?Eng\b|\bBEng\b/i, 'B.Eng.'],
  [/\bB\.?\s?Ed\b|\bBEd\b/i, 'B.Ed.'],
  [/\bLL\.?\s?B\b/i, 'LL.B.'],
  [/\bBBA\b/i, 'BBA'],
];

export function degreeFromDaadName(name: string | undefined): string | undefined {
  if (!name) return undefined;
  for (const [pattern, label] of DEGREE_PATTERNS) {
    if (pattern.test(name)) return label;
  }
  return undefined;
}

export function daadLanguagesFromCourse(languages: string[] | undefined): string[] | undefined {
  const codes: string[] = [];
  for (const language of languages ?? []) {
    const code = languageCode(language);
    if (code && !codes.includes(code)) codes.push(code);
  }
  return codes.length > 0 ? codes : undefined;
}

export interface DaadContext {
  fetchedAt: string;
  rates: Rates | null;
}

export function mapDaadCourse(raw: DaadCourse, ctx: DaadContext): ProgrammeRow | null {
  const id = raw.id === undefined || raw.id === null ? '' : String(raw.id);
  const title = (raw.courseName ?? raw.courseNameShort ?? '').replace(/\s+/g, ' ').trim();
  if (!id || !title) return null;
  const path = raw.link?.trim();
  return {
    source: DAAD_SOURCE,
    sourceKey: id,
    sourceUrl: path ? `${DAAD_SITE}${path.startsWith('/') ? path : `/${path}`}` : `${DAAD_SITE}/`,
    title,
    degree: degreeFromDaadName(title),
    university: { name: (raw.academy ?? '').trim() },
    countryCode: 'DE',
    city: asShown(raw.city),
    fields: raw.subject?.trim() ? [raw.subject.trim()] : [],
    tuition: parseDaadTuition(raw.tuitionFees, ctx.rates),
    durationMonths: monthsFromDurationText(raw.programmeDuration),
    languages: daadLanguagesFromCourse(raw.languages),
    attendance: raw.isElearning ? 'online' : undefined,
    startDates: asShown(raw.beginning) ? [asShown(raw.beginning) as string] : undefined,
    applyDeadlineText: asShown(raw.applicationDeadline),
    fetchedAt: ctx.fetchedAt,
  };
}

// ---------------------------------------------------------------- adapter

export interface DaadOptions {
  cache?: SourceCache;
  rates?: RatesProvider;
  now?: () => number;
}

export function createDaadAdapter(options: DaadOptions = {}): SourceAdapter {
  const cache = options.cache ?? new MemorySourceCache();
  const ratesProvider = options.rates ?? createRatesProvider();
  const now = options.now ?? Date.now;

  return {
    id: DAAD_SOURCE,
    countries: ['DE'],
    credit: DAAD_CREDIT,

    async list(query, fetch: FetchPort, opts = {}) {
      throwIfAborted(opts.signal);
      if (!scopeCovers(query.scope, 'DE', 'Europe')) {
        return { rows: [], total: 0, truncated: false };
      }
      const hash = daadCacheHash(query);
      const nowMs = now();

      const cached = await serveCached(DAAD_SOURCE, hash, query, cache, nowMs, opts.onRow);
      if (cached) return cached;

      const ctx: DaadContext = { fetchedAt: new Date(nowMs).toISOString(), rates: null };
      try {
        ctx.rates = await ratesProvider.get(fetch, opts.signal);
      } catch (error) {
        if (opts.signal?.aborted) throw error;
        ctx.rates = null; // keep the published currency rather than failing the search
      }

      const rows: ProgrammeRow[] = [];
      const seen = new Set<string>();
      let sourceTotal = 0;
      let fetchedCount = 0;
      let offset = 0;

      for (let page = 0; page < DAAD_MAX_PAGES && rows.length < DAAD_MAX_ROWS; page += 1) {
        throwIfAborted(opts.signal);
        const response = await fetch.http(daadUrl(query, offset), {
          method: 'GET',
          headers: { accept: 'application/json' },
          signal: opts.signal,
        });
        if (response.status !== 200) {
          throw new Error(`DAAD International Programmes failed (${response.status})`);
        }
        let payload: DaadPayload;
        try {
          payload = JSON.parse(response.text) as DaadPayload;
        } catch {
          throw new Error('DAAD International Programmes returned invalid JSON');
        }
        if (typeof payload.numResults === 'number') {
          sourceTotal = Math.max(sourceTotal, payload.numResults);
        }
        const courses = Array.isArray(payload.courses) ? payload.courses : [];
        for (const course of courses) {
          if (rows.length >= DAAD_MAX_ROWS) break;
          fetchedCount += 1;
          const mapped = mapDaadCourse(course, ctx);
          if (!mapped || seen.has(mapped.sourceKey)) continue;
          seen.add(mapped.sourceKey);
          rows.push(mapped);
        }
        if (courses.length < DAAD_PAGE_SIZE) break;
        offset += DAAD_PAGE_SIZE;
      }

      if (sourceTotal === 0) sourceTotal = fetchedCount;
      await storeListing(DAAD_SOURCE, hash, cache, rows, sourceTotal, ctx.fetchedAt);
      const result = finish(rows, sourceTotal, sourceTotal > fetchedCount, query);
      for (const row of result.rows) opts.onRow?.(row);
      return result;
    },
  };
}

export const daad: SourceAdapter = createDaadAdapter({ cache: sqliteSourceCache });
