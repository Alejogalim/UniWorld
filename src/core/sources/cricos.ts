/**
 * CRICOS source adapter (plan W2.B2, Australia).
 *
 * CRICOS is the Commonwealth Register of Institutions and Courses for Overseas Students — the
 * legal register of every course Australia may enrol an international student in. It beats
 * Bachelorsportal (6,239 programmes, no official levels) because it is authoritative for the
 * course's existence, AQF level, duration in weeks, language and the provider's published tuition.
 *
 * Transport: data.gov.au is CKAN and the courses resource has a live datastore, so no dataset is
 * bundled. Verified 2026-11-30 against the action API:
 * - `datastore_search_sql` serves this resource and accepts a read-only PostgreSQL SELECT,
 *   including `DISTINCT ON`, `count(*)` and joins across other datastore resources in the same
 *   portal — so one query returns a page of courses with city and provider website already joined.
 * - Resources used: courses `48cacf69-2082-415e-9595-f17d0c3a4af0`, course locations
 *   `4cd2de02-8ba3-4eb2-bac2-fe272cae3f5f`, institutions `7f6941f3-5327-4db7-b556-5f16d77f63c1`.
 * - `Course Level` values: "Bachelor Degree" (3,809, AQF 7) and "Bachelor Honours Degree" (1,461,
 *   AQF 8) are both kept on purpose — the honours year is the standard four-year Australian
 *   bachelor's (an AQF 8 qualification entered from a bachelor's, not a postgraduate degree), and
 *   filtering it out would hide most 4-year courses. Masters, Doctoral, Graduate Diploma/Certificate,
 *   Diploma, Advanced Diploma and Certificate rows are excluded.
 * - `Expired` is "No" or "Yes" (no nulls); only current courses are listed.
 *
 * Tuition: CRICOS publishes the *total course* tuition fee in AUD ("$138,458.00" for a 156-week
 * degree). `Money.period` is 'year' as the Finder compares annual costs, so the annual figure is
 * `total / (weeks / 52.143)` and `asShown` keeps the published total and length. The amount is then
 * converted to EUR with the same rate table Bachelorsportal uses (estimate; original kept in
 * `asShown`), exactly like the BP adapter.
 *
 * Licence: the CKAN package metadata reports `license_id: "cc-by-2.5"`,
 * "Creative Commons Attribution 2.5 Australia" (checked 2026-11-30); attribution is carried in
 * `CRICOS_CREDIT` and commercial reuse is allowed by that licence.
 */
import type { FetchPort, Money, ProgrammeQuery, ProgrammeRow, SourceAdapter } from '../contracts';
import { MemorySourceCache, hashString, sqliteSourceCache, stableKey, type SourceCache } from './cache';
import { auBroadFields, matchIscedf } from './iscedf';
import { languageCode } from './bachelorsportal';
import { createRatesProvider, toEur, type Rates, type RatesProvider } from './rates';
import {
  finish,
  monthsFromWeeks,
  scopeCovers,
  serveCached,
  storeListing,
  throwIfAborted,
  titleCaseCity,
} from './shared';

export const CRICOS_SOURCE = 'cricos' as const;
export const CRICOS_CREDIT = 'Programme data from the CRICOS register (Australian Government)';
export const CRICOS_SQL_URL = 'https://data.gov.au/data/api/3/action/datastore_search_sql';
export const CRICOS_COURSES_RESOURCE = '48cacf69-2082-415e-9595-f17d0c3a4af0';
export const CRICOS_LOCATIONS_RESOURCE = '4cd2de02-8ba3-4eb2-bac2-fe272cae3f5f';
export const CRICOS_INSTITUTIONS_RESOURCE = '7f6941f3-5327-4db7-b556-5f16d77f63c1';
export const CRICOS_PAGE_SIZE = 100;
export const CRICOS_MAX_ROWS = 100;

/** Bachelor-level AQF 7 plus AQF 8 honours, deliberately: honours is the 4-year Australian bachelor. */
export const CRICOS_BACHELOR_LEVELS = ['Bachelor Degree', 'Bachelor Honours Degree'] as const;

const DEGREE_LABEL: Record<string, string> = {
  'Bachelor Degree': 'Bachelor',
  'Bachelor Honours Degree': 'Bachelor (Honours)',
};

export const CRICOS_LEVEL_SQL = CRICOS_BACHELOR_LEVELS.map((level) => `'${level}'`).join(',');

// ---------------------------------------------------------------- query building

function escapeSql(value: string): string {
  return value.replace(/'/g, "''");
}

export function cricosWhere(query: ProgrammeQuery): string {
  const clauses = [`c."Course Level" IN (${CRICOS_LEVEL_SQL})`, `c."Expired" = 'No'`];
  const broad = auBroadFields(matchIscedf(query.fieldOfStudy));
  if (broad.length > 0) {
    clauses.push(`c."Field of Education 1 Broad Field" IN (${broad.map((b) => `'${escapeSql(b)}'`).join(',')})`);
  }
  return clauses.join(' AND ');
}

/** One page of bachelor courses with city and provider website joined; `DISTINCT ON` keeps one row per course. */
export function cricosPageSql(where: string, limit = CRICOS_PAGE_SIZE, offset = 0): string {
  return (
    'SELECT DISTINCT ON (c."CRICOS Course Code") ' +
    'c."CRICOS Provider Code" AS p, c."Institution Name" AS inst, ' +
    'c."CRICOS Course Code" AS code, c."Course Name" AS name, ' +
    'c."Field of Education 1 Broad Field" AS broad, c."Field of Education 1 Narrow Field" AS narrow, ' +
    'c."Course Level" AS lvl, c."Course Language" AS lang, c."Duration (Weeks)" AS weeks, ' +
    'c."Tuition Fee" AS fee, c."Estimated Total Course Cost" AS total, ' +
    'l."Location City" AS city, i."Website" AS site ' +
    `FROM "${CRICOS_COURSES_RESOURCE}" c ` +
    `LEFT JOIN "${CRICOS_LOCATIONS_RESOURCE}" l ON c."CRICOS Course Code" = l."CRICOS Course Code" ` +
    `LEFT JOIN "${CRICOS_INSTITUTIONS_RESOURCE}" i ON c."CRICOS Provider Code" = i."CRICOS Provider Code" ` +
    `WHERE ${where} ` +
    'ORDER BY c."CRICOS Course Code", l."Location City" ' +
    `LIMIT ${limit} OFFSET ${offset}`
  );
}

export function cricosCountSql(where: string): string {
  return `SELECT count(*) AS n FROM "${CRICOS_COURSES_RESOURCE}" c WHERE ${where}`;
}

export function cricosUrl(sql: string): string {
  return `${CRICOS_SQL_URL}?${new URLSearchParams({ sql }).toString()}`;
}

/** Cache identity: field codes and scope; the level allowlist and the expiry filter are constant. */
export function cricosCacheHash(query: ProgrammeQuery): string {
  return hashString(
    stableKey({
      source: CRICOS_SOURCE,
      scope:
        query.scope.kind === 'countries'
          ? { kind: 'countries', codes: [...new Set(query.scope.codes.map((c) => c.toUpperCase()))].sort() }
          : query.scope.kind === 'continent'
            ? { kind: 'continent', continent: query.scope.continent }
            : { kind: 'global' },
      fields: matchIscedf(query.fieldOfStudy),
    }),
  );
}

// ---------------------------------------------------------------- API shapes

export interface CricosRow {
  p?: string;
  inst?: string;
  code?: string;
  name?: string;
  broad?: string;
  narrow?: string;
  lvl?: string;
  lang?: string;
  weeks?: number | string;
  fee?: string;
  total?: string;
  city?: string | null;
  site?: string | null;
  /** Only on the count query, which aliases `count(*)` as `n`. */
  n?: number | string;
}

interface CkanResponse {
  success?: boolean;
  result?: { records?: CricosRow[] };
}

// ---------------------------------------------------------------- row mapping

/** "$138,458.00" → 138458. CRICOS always quotes AUD. */
export function parseAud(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const match = /([0-9][0-9,]*(?:\.[0-9]+)?)/.exec(value);
  if (!match) return undefined;
  const amount = Number(match[1].replace(/,/g, ''));
  return Number.isFinite(amount) ? amount : undefined;
}

/** "02 - Information Technology" → "Information Technology". */
export function stripFieldCode(value: string | undefined): string | undefined {
  const stripped = value?.replace(/^\d{2,4}\s*-\s*/, '').trim();
  return stripped ? stripped : undefined;
}

export function cricosWebsite(value: string | null | undefined): string | undefined {
  const site = value?.trim();
  if (!site) return undefined;
  return /^https?:\/\//i.test(site) ? site : `https://${site}`;
}

export function cricosLanguages(language: string | undefined): string[] | undefined {
  if (!language) return undefined;
  if (/^english/i.test(language.trim())) return ['en'];
  const code = languageCode(language);
  return code ? [code] : undefined;
}

export function cricosAnnualTuition(
  fee: number | undefined,
  weeks: number | undefined,
  rates: Rates | null,
): (Money & { asShown: string }) | undefined {
  if (fee === undefined || fee <= 0) {
    // CRICOS publishes 0 for courses without a tuition fee on the register; keep that as free.
    if (fee === 0) {
      return { amount: 0, currency: 'EUR', period: 'year', asShown: 'AUD 0' };
    }
    return undefined;
  }
  const years = weeks && weeks > 0 ? weeks / 52.143 : 1;
  const annualAud = fee / years;
  const eur = toEur(annualAud, 'AUD', rates);
  const asShown =
    weeks && weeks > 0
      ? `AUD ${fee.toFixed(2)} total over ${weeks} weeks`
      : `AUD ${fee.toFixed(2)}`;
  return eur === null
    ? { amount: Number(annualAud.toFixed(2)), currency: 'AUD', period: 'year', asShown }
    : { amount: Number(eur.toFixed(2)), currency: 'EUR', period: 'year', asShown };
}

export interface CricosContext {
  fetchedAt: string;
  rates: Rates | null;
}

export function mapCricosRow(raw: CricosRow, ctx: CricosContext): ProgrammeRow | null {
  const key = (raw.code ?? '').trim();
  const title = (raw.name ?? '').replace(/\s+/g, ' ').trim();
  if (!key || !title) return null;
  const weeks = typeof raw.weeks === 'string' ? Number(raw.weeks) : raw.weeks;
  const venue = titleCaseCity(raw.city ?? undefined);
  const website = cricosWebsite(raw.site);
  const fields: string[] = [];
  for (const value of [stripFieldCode(raw.broad), stripFieldCode(raw.narrow)]) {
    if (value && !fields.includes(value)) fields.push(value);
  }
  return {
    source: CRICOS_SOURCE,
    sourceKey: key,
    // CRICOS has no per-course public URL; the register is searched by provider, so link the
    // provider's own site and keep the course code as the stable key.
    sourceUrl: website ?? 'https://www.cricos.education.gov.au/',
    title,
    degree: raw.lvl ? DEGREE_LABEL[raw.lvl] : undefined,
    university: { name: (raw.inst ?? '').trim(), website },
    countryCode: 'AU',
    city: venue,
    fields,
    tuition: cricosAnnualTuition(parseAud(raw.fee), weeks, ctx.rates),
    durationMonths: monthsFromWeeks(weeks),
    languages: cricosLanguages(raw.lang),
    // CRICOS registers campus locations; a course with no location is distance/online delivery.
    attendance: venue ? 'on_campus' : undefined,
    fetchedAt: ctx.fetchedAt,
  };
}

// ---------------------------------------------------------------- adapter

export interface CricosOptions {
  cache?: SourceCache;
  rates?: RatesProvider;
  now?: () => number;
}

export function createCricosAdapter(options: CricosOptions = {}): SourceAdapter {
  const cache = options.cache ?? new MemorySourceCache();
  const ratesProvider = options.rates ?? createRatesProvider();
  const now = options.now ?? Date.now;

  return {
    id: CRICOS_SOURCE,
    countries: ['AU'],
    credit: CRICOS_CREDIT,

    async list(query, fetch: FetchPort, opts = {}) {
      throwIfAborted(opts.signal);
      if (!scopeCovers(query.scope, 'AU', 'Oceania')) {
        return { rows: [], total: 0, truncated: false };
      }
      const hash = cricosCacheHash(query);
      const nowMs = now();

      const cached = await serveCached(CRICOS_SOURCE, hash, query, cache, nowMs, opts.onRow);
      if (cached) return cached;

      const where = cricosWhere(query);
      const [pageResponse, countResponse] = await Promise.all([
        fetch.http(cricosUrl(cricosPageSql(where)), {
          method: 'GET',
          headers: { accept: 'application/json' },
          signal: opts.signal,
        }),
        fetch.http(cricosUrl(cricosCountSql(where)), {
          method: 'GET',
          headers: { accept: 'application/json' },
          signal: opts.signal,
        }),
      ]);
      throwIfAborted(opts.signal);
      if (pageResponse.status !== 200 || countResponse.status !== 200) {
        throw new Error(
          `CRICOS datastore failed (${pageResponse.status}/${countResponse.status})`,
        );
      }
      let page: CkanResponse;
      let count: CkanResponse;
      try {
        page = JSON.parse(pageResponse.text) as CkanResponse;
        count = JSON.parse(countResponse.text) as CkanResponse;
      } catch {
        throw new Error('CRICOS datastore returned invalid JSON');
      }
      if (page.success === false || count.success === false) {
        throw new Error('CRICOS datastore rejected the query');
      }

      let rates: Rates | null = null;
      try {
        rates = await ratesProvider.get(fetch, opts.signal);
      } catch (error) {
        if (opts.signal?.aborted) throw error;
        rates = null; // keep AUD rather than failing the whole search
      }
      throwIfAborted(opts.signal);

      const fetchedAt = new Date(nowMs).toISOString();
      const rows: ProgrammeRow[] = [];
      const seen = new Set<string>();
      for (const raw of page.result?.records ?? []) {
        if (rows.length >= CRICOS_MAX_ROWS) break;
        const mapped = mapCricosRow(raw, { fetchedAt, rates });
        if (!mapped || seen.has(mapped.sourceKey)) continue;
        seen.add(mapped.sourceKey);
        rows.push(mapped);
      }
      const counted = Number(count.result?.records?.[0]?.n ?? NaN);
      const sourceTotal = Number.isFinite(counted) ? counted : rows.length;

      await storeListing(CRICOS_SOURCE, hash, cache, rows, sourceTotal, fetchedAt);
      const result = finish(rows, sourceTotal, sourceTotal > rows.length, query);
      for (const row of result.rows) opts.onRow?.(row);
      return result;
    },
  };
}

export const cricos: SourceAdapter = createCricosAdapter({ cache: sqliteSourceCache });
