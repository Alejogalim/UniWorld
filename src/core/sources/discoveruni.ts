/**
 * Discover Uni source adapter (plan W2.B2, United Kingdom — verification layer).
 *
 * Discover Uni is the official UK undergraduate course comparison site (Office for Students et al.).
 * Its API is undocumented but open (no key, no Cloudflare): a service worker-style FastAPI at
 * `https://search-api-v2-prod-hxhpghhdg3dqdhft.uksouth-01.azurewebsites.net`, with `/openapi.json`
 * published. Verified live 2026-11-30:
 *
 * 1. `POST /api/v2/search/` with `SearchQuery` (query + the boolean filters; every field required)
 *    → `[{ courseId, institution }]`. "computer science" with full-time + on-campus + all four
 *    regions returns 3,099 course ids (30,570 nationally, 463 institutions).
 * 2. `POST /api/v2/search/courses/` with `{"courseIds":[...]}` → name, institution, subjects,
 *    length, mode, placement/sandwich/abroad, location. No tuition anywhere.
 *
 * Course ids look like `10007783/G400/Full-time` (institution / course / mode). Part-time and
 * distance variants are excluded at the search step so one course does not list twice.
 *
 * Cost: measured 2026-11-30 — search 0.7–0.9 s warm (4.7 s cold), 20-id detail chunk ~1.1 s.
 * Details are therefore requested in chunks of `DISCOVERUNI_CHUNK` and streamed with `onRow` as each
 * chunk lands, five chunks maximum / 100 rows. First rows arrive at ~2 s, which is why the GB
 * route puts Bachelorsportal first and Discover Uni second (`routing.ts`) — it verifies and fills,
 * it does not lead.
 *
 * Licence — read this before shipping it: the site's terms (checked 2026-11-30) say the copyright
 * is held by the Department for the Economy (NI), HEFCW, the Office for Students and the Scottish
 * Funding Council, and that page text may be copied "provided that the source is acknowledged, the
 * text is not altered and it is not used, wholly or in part, for commercial gain" — it is NOT OGL.
 * Course names/subjects are reproduced unaltered with `DISCOVERUNI_CREDIT` shown; any paid tier
 * needs written permission.
 */
import type { FetchPort, ProgrammeQuery, ProgrammeRow, SourceAdapter } from '../contracts';
import { MemorySourceCache, hashString, sqliteSourceCache, stableKey, type SourceCache } from './cache';
import {
  acceptRow,
  asShown,
  finish,
  monthsFromDurationText,
  scopeCovers,
  serveCached,
  storeListing,
  throwIfAborted,
} from './shared';

export const DISCOVERUNI_SOURCE = 'discoveruni' as const;
export const DISCOVERUNI_CREDIT = 'Course data from Discover Uni (Office for Students)';
export const DISCOVERUNI_API = 'https://search-api-v2-prod-hxhpghhdg3dqdhft.uksouth-01.azurewebsites.net';
export const DISCOVERUNI_SEARCH_URL = `${DISCOVERUNI_API}/api/v2/search/`;
export const DISCOVERUNI_COURSES_URL = `${DISCOVERUNI_API}/api/v2/search/courses/`;
export const DISCOVERUNI_CHUNK = 20;
export const DISCOVERUNI_MAX_CHUNKS = 5;
export const DISCOVERUNI_MAX_ROWS = DISCOVERUNI_CHUNK * DISCOVERUNI_MAX_CHUNKS; // 100

// ---------------------------------------------------------------- API shapes

export interface DiscoverUniId {
  courseId?: string;
  institution?: string;
}

export interface LocalizedPair {
  en?: string;
  cy?: string;
}

export interface DiscoverUniCourse {
  courseId?: string;
  name?: string;
  institutionId?: number;
  institution?: string;
  subjects?: LocalizedPair[];
  length?: string;
  mode?: LocalizedPair;
  location?: string[];
  url?: string;
}

export interface DiscoverUniSearchBody {
  query: string;
  selectedInstitutions: string[];
  modeFullTime: boolean;
  modePartTime: boolean;
  locOnCampus: boolean;
  locDistanceLearning: boolean;
  regionScotland: boolean;
  regionWales: boolean;
  regionNorthernIreland: boolean;
  regionEngland: boolean;
  postcodeQuery: string | null;
  postcodeDistance: number;
  cityQuery: string | null;
  cityDistance: number;
}

/** The body the site itself sends; every field is required by the schema. */
export function discoveruniBody(query: ProgrammeQuery): DiscoverUniSearchBody {
  return {
    query: query.fieldOfStudy.join(' ').trim(),
    selectedInstitutions: [],
    modeFullTime: true,
    modePartTime: false,
    locOnCampus: true,
    locDistanceLearning: false,
    regionScotland: true,
    regionWales: true,
    regionNorthernIreland: true,
    regionEngland: true,
    postcodeQuery: null,
    postcodeDistance: 25,
    cityQuery: null,
    cityDistance: 25,
  };
}

/** Course-detail URL used by the site (`/course-details/<courseId>/`; the id already has slashes). */
export function discoveruniCourseUrl(courseId: string): string {
  return `https://www.discoveruni.gov.uk/course-details/${courseId}/`;
}

export function discoveruniCacheHash(query: ProgrammeQuery): string {
  return hashString(
    stableKey({
      source: DISCOVERUNI_SOURCE,
      scope: query.scope.kind === 'countries' ? { kind: 'countries', codes: ['GB'] } : query.scope,
      q: query.fieldOfStudy.join(' ').trim(),
    }),
  );
}

// ---------------------------------------------------------------- row mapping

const DEGREE_PATTERNS: Array<[RegExp, string]> = [
  [/\bMEng\b/, 'MEng'],
  [/\bMMath\b/, 'MMath'],
  [/\bBEng\b/, 'B.Eng.'],
  [/\bBSc\b/, 'B.Sc.'],
  [/\bBA\b/, 'B.A.'],
  [/\bMBChB\b/, 'MBChB'],
  [/\bLLB\b/, 'LL.B.'],
  [/\bBMus\b/, 'BMus'],
  [/\bMA\b/, 'MA'],
];

/** UK course names start with the award ("BSc Computer Science", "MA Computing Science"). */
export function degreeFromUkName(name: string | undefined): string | undefined {
  if (!name) return undefined;
  const head = name.trim().split(/\s+/)[0] ?? '';
  for (const [pattern, label] of DEGREE_PATTERNS) {
    if (pattern.test(head)) return label;
  }
  return undefined;
}

export interface DiscoverUniContext {
  fetchedAt: string;
}

export function mapDiscoverUniCourse(
  raw: DiscoverUniCourse,
  ctx: DiscoverUniContext,
): ProgrammeRow | null {
  const id = raw.courseId?.trim();
  const title = (raw.name ?? '').replace(/\s+/g, ' ').trim();
  if (!id || !title) return null;
  const fields: string[] = [];
  for (const subject of raw.subjects ?? []) {
    const label = asShown(subject.en);
    if (label && !fields.includes(label)) fields.push(label);
  }
  const city = raw.location?.map((l) => l.trim()).find(Boolean);
  const mode = `${raw.mode?.en ?? ''}`.toLowerCase();
  return {
    source: DISCOVERUNI_SOURCE,
    sourceKey: id,
    sourceUrl: discoveruniCourseUrl(id),
    title,
    degree: degreeFromUkName(title),
    university: { name: (raw.institution ?? '').trim() },
    countryCode: 'GB',
    city,
    fields,
    // Discover Uni publishes no fees.
    durationMonths: monthsFromDurationText(raw.length),
    // UK undergraduate courses are taught and assessed in English.
    languages: ['en'],
    attendance: 'on_campus',
    pace: mode.includes('part-time') ? 'part_time' : mode.includes('full-time') ? 'full_time' : undefined,
    fetchedAt: ctx.fetchedAt,
  };
}

// ---------------------------------------------------------------- adapter

export interface DiscoverUniOptions {
  cache?: SourceCache;
  now?: () => number;
}

export function createDiscoverUniAdapter(options: DiscoverUniOptions = {}): SourceAdapter {
  const cache = options.cache ?? new MemorySourceCache();
  const now = options.now ?? Date.now;

  return {
    id: DISCOVERUNI_SOURCE,
    countries: ['GB'],
    credit: DISCOVERUNI_CREDIT,

    async list(query, fetch: FetchPort, opts = {}) {
      throwIfAborted(opts.signal);
      if (!scopeCovers(query.scope, 'GB', 'Europe')) {
        return { rows: [], total: 0, truncated: false };
      }
      const hash = discoveruniCacheHash(query);
      const nowMs = now();

      const cached = await serveCached(DISCOVERUNI_SOURCE, hash, query, cache, nowMs, opts.onRow);
      if (cached) return cached;

      const searchResponse = await fetch.http(DISCOVERUNI_SEARCH_URL, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify(discoveruniBody(query)),
        signal: opts.signal,
      });
      if (searchResponse.status !== 200) {
        throw new Error(`Discover Uni search failed (${searchResponse.status})`);
      }
      let matches: DiscoverUniId[];
      try {
        const parsed = JSON.parse(searchResponse.text) as unknown;
        matches = Array.isArray(parsed) ? (parsed as DiscoverUniId[]) : [];
      } catch {
        throw new Error('Discover Uni search returned invalid JSON');
      }
      const ids = matches
        .map((match) => match.courseId?.trim())
        .filter((id): id is string => Boolean(id))
        .slice(0, DISCOVERUNI_MAX_ROWS);
      if (ids.length === 0) {
        await storeListing(DISCOVERUNI_SOURCE, hash, cache, [], 0, new Date(nowMs).toISOString());
        return { rows: [], total: 0, truncated: false };
      }

      const fetchedAt = new Date(nowMs).toISOString();
      const rows: ProgrammeRow[] = [];
      const seen = new Set<string>();
      for (let chunk = 0; chunk < DISCOVERUNI_MAX_CHUNKS; chunk += 1) {
        const slice = ids.slice(chunk * DISCOVERUNI_CHUNK, (chunk + 1) * DISCOVERUNI_CHUNK);
        if (slice.length === 0) break;
        throwIfAborted(opts.signal);
        const response = await fetch.http(DISCOVERUNI_COURSES_URL, {
          method: 'POST',
          headers: { accept: 'application/json', 'content-type': 'application/json' },
          body: JSON.stringify({ courseIds: slice }),
          signal: opts.signal,
        });
        if (response.status !== 200) {
          throw new Error(`Discover Uni course details failed (${response.status})`);
        }
        let courses: DiscoverUniCourse[];
        try {
          const parsed = JSON.parse(response.text) as unknown;
          courses = Array.isArray(parsed) ? (parsed as DiscoverUniCourse[]) : [];
        } catch {
          throw new Error('Discover Uni course details returned invalid JSON');
        }
        for (const course of courses) {
          const mapped = mapDiscoverUniCourse(course, { fetchedAt });
          if (!mapped || seen.has(mapped.sourceKey)) continue;
          seen.add(mapped.sourceKey);
          rows.push(mapped);
          if (acceptRow(mapped, query)) opts.onRow?.(mapped);
        }
      }

      await storeListing(DISCOVERUNI_SOURCE, hash, cache, rows, matches.length, fetchedAt);
      return finish(rows, matches.length, matches.length > ids.length, query);
    },
  };
}

export const discoveruni: SourceAdapter = createDiscoverUniAdapter({ cache: sqliteSourceCache });
