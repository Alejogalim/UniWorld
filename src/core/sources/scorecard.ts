/**
 * College Scorecard source adapter (plan W2.B2, United States).
 *
 * The U.S. Department of Education publishes the College Scorecard as an open API: institution
 * data plus field-of-study (CIP) data, including the credential level and the school's published
 * in-state / out-of-state tuition. It is the U.S. national register for what a student can apply
 * to, so it is asked before Bachelorsportal (see `routing.ts`).
 *
 * Endpoint (verified live 2026-12-01 with a key):
 * `GET https://api.data.gov/ed/collegescorecard/v1/schools`
 * with `fields`, `page`, `per_page` (max 100), `sort` and field filters. Filters used here:
 * - `latest.programs.cip_4_digit.credential.level=3` — CIP credential level 3 is *Bachelor's
 *   degree* (5 is master's, 6 doctoral, 8 graduate certificate; read off the API's own
 *   `credential.title` values on 2026-12-01). Applying it server-side keeps every other level out.
 * - `latest.programs.cip_4_digit.code__range=XX00..XX99` — one CIP 2-digit series. A range is the
 *   only way to ask for a whole field: the API's value lists accept exact codes only, and repeated
 *   `code=` parameters keep the last one. Filtering also prunes the nested program array, so each
 *   returned school carries just the programmes in that series (verified live).
 *
 * Key: api.data.gov requires one (`API_KEY_MISSING`, HTTP 403, without it). `DEMO_KEY` exists for
 * a handful of fixture-recording calls and is never sent by the app. The adapter takes an optional
 * key — a string or a loader. The app reads the keychain account `SCORECARD_KEY_ACCOUNT` set in
 * Settings → Data sources (`routing.ts`); scripts fall back to `SCORECARD_API_KEY` /
 * `DATA_GOV_API_KEY` through `scorecardKeyFromEnv()`. With no key, `list` throws
 * `ScorecardKeyError` carrying `SCORECARD_KEY_REASON`; the Finder catches per-source errors, so the
 * U.S. search still returns Bachelorsportal rows and the reason reaches its log.
 * Rate limit with a key: 1,000 requests/hour per IP; one search is at most three series × two
 * pages and the listing is cached for 7 days, so a warm search makes no request at all.
 *
 * `total` is the register's own count of institutions with a bachelor's programme in the field —
 * the API counts schools, not programmes — pulled up to the row count when one school lists
 * several CIP programmes. `truncated` is set when the page or row cap stopped the list; both are
 * kept in the cached listing, so a cache hit reports the same thing as the first fetch.
 *
 * What is intentionally NOT here:
 * - **A programme-level tuition.** The API's programme objects carry outcomes, not fees; the
 *   published tuition is the institution's (`latest.cost.tuition.in_state` /
 *   `.out_of_state`, annual, USD). The out-of-state figure is used because that is what a
 *   non-resident international applicant is charged at a public institution; both figures stay in
 *   `asShown`, and a private institution publishes one figure for both.
 * - **Duration, start dates and delivery.** The register publishes none of them per programme, so
 *   they stay undefined rather than being invented.
 * - **State and city disambiguation.** Only the city is kept, as in every other adapter.
 *
 * Licence: the data.gov catalogue entry for the College Scorecard declares
 * `license: http://www.opendefinition.org/licenses/cc-by` (checked 2026-12-01). Attribution is
 * carried in `SCORECARD_CREDIT`.
 */
import type { FetchPort, Money, ProgrammeQuery, ProgrammeRow, SourceAdapter } from '../contracts';
import { MemorySourceCache, hashString, sqliteSourceCache, stableKey, type SourceCache } from './cache';
import { normalizeName } from './disciplines';
import { finish, scopeCovers, serveCached, storeListing, throwIfAborted } from './shared';

export const SCORECARD_SOURCE = 'scorecard' as const;
export const SCORECARD_CREDIT =
  'Programme and tuition data from College Scorecard (U.S. Department of Education), CC BY';
export const SCORECARD_API = 'https://api.data.gov/ed/collegescorecard/v1/schools';
export const SCORECARD_SCHOOL_URL = 'https://collegescorecard.ed.gov/school/';
export const SCORECARD_PAGE_SIZE = 100;
/** Pages per CIP series; two pages = 200 schools, more programmes than the row cap keeps. */
export const SCORECARD_PAGES_PER_SERIES = 2;
/** A query that names three fields is already broad; more series only dilute the rows. */
export const SCORECARD_MAX_SERIES = 3;
export const SCORECARD_MAX_ROWS = 200;
/** CIP credential level for a bachelor's degree (see the header). */
export const SCORECARD_BACHELOR_LEVEL = 3;

/** The fields the adapter reads; requesting only these keeps one page at a few dozen KB. */
export const SCORECARD_FIELDS = [
  'id',
  'school.name',
  'school.city',
  'school.school_url',
  'latest.cost.tuition.in_state',
  'latest.cost.tuition.out_of_state',
  'latest.programs.cip_4_digit.code',
  'latest.programs.cip_4_digit.title',
  'latest.programs.cip_4_digit.credential.level',
  'latest.programs.cip_4_digit.credential.title',
].join(',');

/** Keychain account for the api.data.gov key (Settings → Data sources), not an AI provider. */
export const SCORECARD_KEY_ACCOUNT = 'scorecard';

export const SCORECARD_KEY_REASON =
  'College Scorecard needs an api.data.gov API key (Settings → Data sources); U.S. programmes come from Bachelorsportal only.';

export class ScorecardKeyError extends Error {
  constructor() {
    super(SCORECARD_KEY_REASON);
    this.name = 'ScorecardKeyError';
  }
}

/** Node's `process`, declared locally because the app build has no `@types/node`. */
declare const process: { env?: Record<string, string | undefined> } | undefined;

/** `SCORECARD_API_KEY` first, then the generic `DATA_GOV_API_KEY`; null when neither is set. */
export function scorecardKeyFromEnv(): string | null {
  if (typeof process === 'undefined' || process === null) return null;
  return process.env?.SCORECARD_API_KEY?.trim() || process.env?.DATA_GOV_API_KEY?.trim() || null;
}

// ---------------------------------------------------------------- CIP → field matching

/**
 * CIP 2020 2-digit series and the English phrases that point at them. Same pivot rule as
 * `iscedf.ts`: the Finder sends English field-of-study phrases, CIP is the register's own
 * taxonomy. Keywords avoid single generic words ("science", "art") so a phrase cannot match half
 * the table; the overlap score picks the specific series ("software engineering" → 11 over 14).
 */
export const CIP_SERIES: ReadonlyArray<{ series: string; name: string; keywords: string[] }> = [
  { series: '01', name: 'Agriculture, Agriculture Operations, and Related Sciences', keywords: ['agriculture', 'agronomy', 'animal science', 'horticulture', 'plant science', 'soil science', 'crop science', 'dairy science', 'aquaculture'] },
  { series: '03', name: 'Natural Resources and Conservation', keywords: ['natural resources', 'conservation', 'environmental science', 'environmental studies', 'wildlife', 'forestry', 'fisheries', 'natural resource management'] },
  { series: '04', name: 'Architecture and Related Services', keywords: ['architecture', 'architectural', 'urban planning', 'city planning', 'landscape architecture', 'interior architecture'] },
  { series: '05', name: 'Area, Ethnic, Cultural, Gender, and Group Studies', keywords: ['area studies', 'ethnic studies', 'gender studies', "women's studies", 'cultural studies', 'american studies', 'latin american studies', 'asian studies', 'african studies', 'european studies'] },
  { series: '09', name: 'Communication, Journalism, and Related Programs', keywords: ['communication', 'communications', 'journalism', 'media studies', 'broadcasting', 'public relations', 'advertising', 'speech communication'] },
  { series: '10', name: 'Communications Technologies/Technicians and Support Services', keywords: ['communications technology', 'audiovisual', 'graphic communications', 'recording arts'] },
  { series: '11', name: 'Computer and Information Sciences and Support Services', keywords: ['computer science', 'computing', 'informatics', 'information technology', 'information systems', 'software engineering', 'cybersecurity', 'artificial intelligence', 'computer programming', 'network administration', 'web development', 'data processing'] },
  { series: '12', name: 'Personal and Culinary Services', keywords: ['culinary', 'cooking', 'cosmetology', 'barbering', 'personal services'] },
  { series: '13', name: 'Education', keywords: ['education', 'teaching', 'teacher', 'pedagogy', 'curriculum', 'elementary education', 'secondary education', 'special education', 'early childhood education'] },
  { series: '14', name: 'Engineering', keywords: ['engineering', 'mechanical engineering', 'electrical engineering', 'civil engineering', 'chemical engineering', 'aerospace engineering', 'biomedical engineering', 'industrial engineering', 'computer engineering', 'materials engineering', 'nuclear engineering'] },
  { series: '15', name: 'Engineering/Engineering-Related Technologies/Technicians', keywords: ['engineering technology', 'drafting', 'cad', 'industrial technology', 'electromechanical', 'instrumentation'] },
  { series: '16', name: 'Foreign Languages, Literatures, and Linguistics', keywords: ['foreign languages', 'languages', 'linguistics', 'translation', 'interpreting', 'spanish', 'french', 'german', 'chinese', 'japanese', 'arabic', 'russian', 'italian', 'portuguese'] },
  { series: '19', name: 'Family and Consumer Sciences/Human Sciences', keywords: ['family studies', 'human development', 'nutrition science', 'apparel', 'textiles', 'consumer sciences', 'child development', 'family and consumer sciences'] },
  { series: '22', name: 'Legal Professions and Studies', keywords: ['law', 'legal studies', 'paralegal', 'pre-law', 'jurisprudence'] },
  { series: '23', name: 'English Language and Literature/Letters', keywords: ['english', 'literature', 'creative writing', 'rhetoric', 'composition', 'english literature', 'american literature'] },
  { series: '24', name: 'Liberal Arts and Sciences, General Studies and Humanities', keywords: ['liberal arts', 'general studies', 'humanities', 'liberal studies', 'general education'] },
  { series: '25', name: 'Library Science', keywords: ['library science', 'librarianship', 'archival science'] },
  { series: '26', name: 'Biological and Biomedical Sciences', keywords: ['biology', 'biochemistry', 'microbiology', 'molecular biology', 'genetics', 'neuroscience', 'biomedical sciences', 'zoology', 'botany', 'immunology', 'cell biology', 'ecology', 'marine biology', 'biotechnology'] },
  { series: '27', name: 'Mathematics and Statistics', keywords: ['mathematics', 'math', 'statistics', 'applied mathematics', 'actuarial science', 'pure mathematics', 'mathematical sciences'] },
  { series: '28', name: 'Military Science, Leadership and Operational Art', keywords: ['military science', 'military leadership'] },
  { series: '29', name: 'Military Technologies and Applied Sciences', keywords: ['military technology', 'military technologies'] },
  { series: '30', name: 'Multi/Interdisciplinary Studies', keywords: ['interdisciplinary', 'multidisciplinary', 'data science', 'cognitive science', 'sustainability', 'global studies', 'international studies', 'peace studies', 'computational science', 'museum studies'] },
  { series: '31', name: 'Parks, Recreation, Leisure, Fitness, and Kinesiology', keywords: ['kinesiology', 'exercise science', 'sports management', 'sport management', 'recreation', 'parks', 'fitness', 'sports studies'] },
  { series: '38', name: 'Philosophy and Religious Studies', keywords: ['philosophy', 'ethics', 'logic'] },
  { series: '39', name: 'Theology and Religious Vocations', keywords: ['theology', 'religion', 'ministry', 'divinity', 'religious studies'] },
  { series: '40', name: 'Physical Sciences', keywords: ['physics', 'chemistry', 'astronomy', 'geology', 'earth science', 'atmospheric science', 'oceanography', 'planetary science', 'physical science'] },
  { series: '41', name: 'Science Technologies/Technicians', keywords: ['science technology', 'laboratory technology', 'chemical technology'] },
  { series: '42', name: 'Psychology', keywords: ['psychology', 'clinical psychology', 'counseling psychology', 'behavioral science'] },
  { series: '43', name: 'Homeland Security, Law Enforcement, Firefighting and Related Protective Services', keywords: ['criminal justice', 'criminology', 'law enforcement', 'homeland security', 'fire science', 'forensic science', 'security studies', 'corrections'] },
  { series: '44', name: 'Public Administration and Social Service Professions', keywords: ['social work', 'public administration', 'public policy', 'nonprofit management', 'community development'] },
  { series: '45', name: 'Social Sciences', keywords: ['economics', 'political science', 'politics', 'sociology', 'anthropology', 'geography', 'international relations', 'government', 'social science', 'demography', 'urban studies'] },
  { series: '46', name: 'Construction Trades', keywords: ['construction', 'carpentry', 'plumbing', 'electrical trades'] },
  { series: '47', name: 'Mechanic and Repair Technologies/Technicians', keywords: ['automotive', 'mechanic', 'diesel', 'hvac', 'repair technology'] },
  { series: '48', name: 'Precision Production', keywords: ['welding', 'machining', 'manufacturing technology', 'precision production'] },
  { series: '49', name: 'Transportation and Materials Moving', keywords: ['aviation', 'pilot', 'transportation', 'marine transportation'] },
  { series: '50', name: 'Visual and Performing Arts', keywords: ['art', 'fine arts', 'visual arts', 'design', 'graphic design', 'industrial design', 'interior design', 'fashion design', 'music', 'theatre', 'theater', 'dance', 'film', 'cinema', 'photography', 'animation', 'painting', 'sculpture', 'performing arts'] },
  { series: '51', name: 'Health Professions and Related Programs', keywords: ['health', 'medicine', 'medical', 'nursing', 'dentistry', 'dental', 'pharmacy', 'pharmaceutical', 'physical therapy', 'occupational therapy', 'public health', 'physician assistant', 'veterinary', 'optometry', 'radiology', 'sonography', 'respiratory therapy', 'speech pathology', 'audiology', 'health administration'] },
  { series: '52', name: 'Business, Management, Marketing, and Related Support Services', keywords: ['business', 'business administration', 'management', 'marketing', 'accounting', 'finance', 'entrepreneurship', 'human resources', 'supply chain', 'international business', 'hospitality management', 'tourism management', 'retail', 'sales', 'operations management'] },
  { series: '54', name: 'History', keywords: ['history', 'american history', 'european history'] },
];

function tokens(value: string): string[] {
  const normalized = normalizeName(value);
  return normalized ? normalized.split(' ') : [];
}

const cipKeywordIndex = CIP_SERIES.flatMap((entry) =>
  entry.keywords.map((keyword) => ({ series: entry.series, tokens: tokens(keyword) })),
);

/**
 * Resolves English phrases to CIP 2-digit series, best match first. The rule is the one
 * `iscedf.ts` uses: a phrase matches a keyword when one's tokens all appear in the other; the
 * score is the overlap ratio, so "computer science" beats the broader "computing" for the same
 * phrase. Unknown phrasing matches nothing and the adapter asks for all programmes.
 */
export function matchCipSeries(phrases: string[]): string[] {
  const scores = new Map<string, number>();
  for (const phrase of phrases) {
    const phraseTokens = new Set(tokens(phrase));
    if (phraseTokens.size === 0) continue;
    for (const keyword of cipKeywordIndex) {
      const everyPhraseTokenInKeyword = [...phraseTokens].every((t) => keyword.tokens.includes(t));
      const everyKeywordTokenInPhrase = keyword.tokens.every((t) => phraseTokens.has(t));
      if (!everyPhraseTokenInKeyword && !everyKeywordTokenInPhrase) continue;
      const matched = keyword.tokens.filter((t) => phraseTokens.has(t)).length;
      const score = matched / Math.max(phraseTokens.size, keyword.tokens.length);
      if (score > (scores.get(keyword.series) ?? 0)) scores.set(keyword.series, score);
    }
  }
  return [...scores.entries()]
    .sort((a, b) => (b[1] !== a[1] ? b[1] - a[1] : a[0] < b[0] ? -1 : 1))
    .map(([series]) => series);
}

/** `[series]00..[series]99`, the CIP range covering one 2-digit series. */
export function cipRange(series: string): string {
  return `${series}00..${series}99`;
}

// ---------------------------------------------------------------- query building

export function scorecardUrl(apiKey: string, series: string | null, page = 0): string {
  const params = new URLSearchParams({
    api_key: apiKey,
    fields: SCORECARD_FIELDS,
    per_page: String(SCORECARD_PAGE_SIZE),
    page: String(page),
  });
  params.set('latest.programs.cip_4_digit.credential.level', String(SCORECARD_BACHELOR_LEVEL));
  if (series) params.set('latest.programs.cip_4_digit.code__range', cipRange(series));
  return `${SCORECARD_API}?${params.toString()}`;
}

/** Cache identity: the scope and the CIP series asked for (the bachelor filter is constant). */
export function scorecardCacheHash(query: ProgrammeQuery): string {
  return hashString(
    stableKey({
      source: SCORECARD_SOURCE,
      scope:
        query.scope.kind === 'countries'
          ? { kind: 'countries', codes: [...new Set(query.scope.codes.map((c) => c.toUpperCase()))].sort() }
          : query.scope.kind === 'continent'
            ? { kind: 'continent', continent: query.scope.continent }
            : { kind: 'global' },
      series: matchCipSeries(query.fieldOfStudy),
      level: SCORECARD_BACHELOR_LEVEL,
    }),
  );
}

// ---------------------------------------------------------------- API shapes

export interface ScorecardCredential {
  level?: number;
  title?: string;
}

export interface ScorecardProgram {
  code?: string;
  title?: string;
  credential?: ScorecardCredential;
}

export interface ScorecardSchool {
  id?: number;
  'school.name'?: string;
  'school.city'?: string;
  'school.school_url'?: string;
  'latest.cost.tuition.in_state'?: number | null;
  'latest.cost.tuition.out_of_state'?: number | null;
  'latest.programs.cip_4_digit'?: ScorecardProgram[] | null;
}

export interface ScorecardPayload {
  metadata?: { page?: number; total?: number; per_page?: number };
  results?: ScorecardSchool[];
}

// ---------------------------------------------------------------- row mapping

/** "Computer Science." → "Computer Science" (CIP titles are published with a full stop). */
export function cipTitle(value: string | undefined | null): string {
  return (value ?? '').replace(/\s+/g, ' ').trim().replace(/\.+$/, '');
}

/** "www.aamu.edu/" → "https://www.aamu.edu/"; an empty value stays undefined. */
export function scorecardWebsite(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

export function scorecardSchoolUrl(id: number | string): string {
  return `${SCORECARD_SCHOOL_URL}?${id}`;
}

function positiveAmount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

function usd(amount: number): string {
  const fixed = Math.round(amount * 100) / 100;
  return `US$ ${String(fixed).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;
}

/**
 * The institution's annual published tuition. `amount` is the out-of-state figure when there is
 * one (what a non-resident applicant pays at a public institution); both stay in `asShown`. A
 * published 0 is treated as "not reported": the register uses it for schools with no tuition data,
 * so keeping it would make every such programme look free.
 */
export function scorecardTuition(
  inState: unknown,
  outOfState: unknown,
): (Money & { asShown: string }) | undefined {
  const home = positiveAmount(inState);
  const abroad = positiveAmount(outOfState);
  if (home === undefined && abroad === undefined) return undefined;
  const amount = abroad ?? (home as number);
  const asShown =
    abroad !== undefined && home !== undefined
      ? abroad === home
        ? `${usd(abroad)} per year (in-state and out-of-state)`
        : `${usd(abroad)} out-of-state / ${usd(home)} in-state per year`
      : abroad !== undefined
        ? `${usd(abroad)} out-of-state per year`
        : `${usd(home as number)} in-state per year`;
  return { amount, currency: 'USD', period: 'year', asShown };
}

export interface ScorecardContext {
  fetchedAt: string;
}

/** One (institution, CIP programme) pair → one listing row; null when it cannot be identified. */
export function mapScorecardProgram(
  school: ScorecardSchool,
  program: ScorecardProgram,
  ctx: ScorecardContext,
): ProgrammeRow | null {
  const id = school.id;
  const code = program.code?.trim();
  const title = cipTitle(program.title);
  const name = (school['school.name'] ?? '').replace(/\s+/g, ' ').trim();
  if (id === undefined || id === null || !code || !title || !name) return null;
  // The API filter already restricts to bachelor's; this keeps an unfiltered response honest.
  const level = program.credential?.level;
  if (typeof level === 'number' && level !== SCORECARD_BACHELOR_LEVEL) return null;
  const city = school['school.city']?.trim();
  const website = scorecardWebsite(school['school.school_url']);
  const degree = program.credential?.title?.trim();
  return {
    source: SCORECARD_SOURCE,
    sourceKey: `${id}:${code}`,
    sourceUrl: scorecardSchoolUrl(id),
    title,
    degree: degree || undefined,
    university: { name, website },
    countryCode: 'US',
    city: city || undefined,
    fields: [title],
    tuition: scorecardTuition(
      school['latest.cost.tuition.in_state'],
      school['latest.cost.tuition.out_of_state'],
    ),
    // The register publishes no language; U.S. bachelor's programmes are taught in English.
    languages: ['en'],
    fetchedAt: ctx.fetchedAt,
  };
}

// ---------------------------------------------------------------- adapter

export interface ScorecardOptions {
  cache?: SourceCache;
  now?: () => number;
  /** api.data.gov key, a loader for it, or null/undefined when the user has none. */
  apiKey?: string | null | (() => string | null | Promise<string | null>);
}

async function resolveKey(source: ScorecardOptions['apiKey']): Promise<string | null> {
  const value = typeof source === 'function' ? await source() : source;
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

export function createScorecardAdapter(options: ScorecardOptions = {}): SourceAdapter {
  const cache = options.cache ?? new MemorySourceCache();
  const now = options.now ?? Date.now;

  return {
    id: SCORECARD_SOURCE,
    countries: ['US'],
    credit: SCORECARD_CREDIT,

    async list(query, fetch: FetchPort, opts = {}) {
      throwIfAborted(opts.signal);
      if (!scopeCovers(query.scope, 'US', 'North America')) {
        return { rows: [], total: 0, truncated: false };
      }

      const hash = scorecardCacheHash(query);
      const nowMs = now();

      // A cached listing needs no key: the rows are already paid for.
      const cached = await serveCached(SCORECARD_SOURCE, hash, query, cache, nowMs, opts.onRow);
      if (cached) return cached;

      const apiKey = await resolveKey(options.apiKey);
      if (!apiKey) throw new ScorecardKeyError();

      const series = matchCipSeries(query.fieldOfStudy).slice(0, SCORECARD_MAX_SERIES);
      const targets: Array<string | null> = series.length > 0 ? series : [null];
      const fetchedAt = new Date(nowMs).toISOString();
      const rows: ProgrammeRow[] = [];
      const seen = new Set<string>();
      let truncated = false;
      let reportedTotal = 0;

      for (const target of targets) {
        let fetchedSchools = 0;
        for (let page = 0; page < SCORECARD_PAGES_PER_SERIES; page += 1) {
          if (rows.length >= SCORECARD_MAX_ROWS) {
            truncated = true;
            break;
          }
          throwIfAborted(opts.signal);
          const response = await fetch.http(scorecardUrl(apiKey, target, page), {
            method: 'GET',
            headers: { accept: 'application/json' },
            signal: opts.signal,
          });
          if (response.status === 401 || response.status === 403) throw new ScorecardKeyError();
          if (response.status === 429) {
            throw new Error('College Scorecard rate limit reached (429); try again later.');
          }
          if (response.status !== 200) {
            throw new Error(`College Scorecard failed (${response.status})`);
          }
          let payload: ScorecardPayload;
          try {
            payload = JSON.parse(response.text) as ScorecardPayload;
          } catch {
            throw new Error('College Scorecard returned invalid JSON');
          }
          const results = Array.isArray(payload.results) ? payload.results : [];
          fetchedSchools += results.length;

          for (const school of results) {
            const programs = Array.isArray(school['latest.programs.cip_4_digit'])
              ? school['latest.programs.cip_4_digit']
              : [];
            for (const program of programs) {
              if (rows.length >= SCORECARD_MAX_ROWS) break;
              const mapped = mapScorecardProgram(school, program, { fetchedAt });
              if (!mapped || seen.has(mapped.sourceKey)) continue;
              seen.add(mapped.sourceKey);
              rows.push(mapped);
            }
          }

          const reported =
            typeof payload.metadata?.total === 'number' ? payload.metadata.total : fetchedSchools;
          // The API counts institutions, not programmes: one number per series, not per page.
          if (page === 0) reportedTotal += reported;
          const moreSchools = reported > fetchedSchools;
          if (moreSchools) truncated = true;
          if (results.length < SCORECARD_PAGE_SIZE || !moreSchools) break;
        }
        if (rows.length >= SCORECARD_MAX_ROWS) {
          truncated = true;
          break;
        }
      }

      // The register reports institutions, not programmes; when that count is smaller than the
      // rows (a single school can carry several CIP programmes) the rows win, so `total` never
      // looks like fewer matches than the list shows.
      const sourceTotal = Math.max(reportedTotal, rows.length);
      await storeListing(SCORECARD_SOURCE, hash, cache, rows, sourceTotal, fetchedAt);
      const result = finish(rows, sourceTotal, truncated, query);
      for (const row of result.rows) opts.onRow?.(row);
      return result;
    },
  };
}

export const scorecard: SourceAdapter = createScorecardAdapter({
  cache: sqliteSourceCache,
  apiKey: scorecardKeyFromEnv,
});
