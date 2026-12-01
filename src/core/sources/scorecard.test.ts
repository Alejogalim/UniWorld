import { describe, expect, it } from 'bun:test';
import type { ProgrammeQuery, ProgrammeRow } from '../contracts';
import { MemorySourceCache } from './cache';
import {
  SCORECARD_CREDIT,
  SCORECARD_MAX_ROWS,
  ScorecardKeyError,
  cipTitle,
  createScorecardAdapter,
  mapScorecardProgram,
  matchCipSeries,
  scorecardKeyFromEnv,
  scorecardTuition,
  scorecardUrl,
  type ScorecardPayload,
  type ScorecardSchool,
} from './scorecard';
import fixture from './fixtures/scorecard-cs-bachelor.json';
import { StubFetch, jsonResult } from './testing';

const query: ProgrammeQuery = {
  scope: { kind: 'countries', codes: ['US'] },
  fieldOfStudy: ['Computer Science'],
  degreeKeywords: [],
  freeOnly: false,
};

const NOW = Date.parse('2026-12-01T10:00:00.000Z');
const KEY = 'test-key';

/** The recorded api.data.gov payload; the cast is the fixture boundary (JSON, not typed data). */
const payload = fixture as unknown as ScorecardPayload;
const SCHOOLS = payload.results ?? [];
const FIRST = SCHOOLS[0] as ScorecardSchool;
const FIRST_PROGRAM = FIRST['latest.programs.cip_4_digit']?.[0] as NonNullable<
  ScorecardSchool['latest.programs.cip_4_digit']
>[number];

function adapter(options: { cache?: MemorySourceCache; apiKey?: string | null } = {}) {
  return createScorecardAdapter({
    cache: options.cache ?? new MemorySourceCache(),
    now: () => NOW,
    apiKey: options.apiKey === undefined ? KEY : options.apiKey,
  });
}

function programCount(): number {
  return SCHOOLS.reduce(
    (sum, school) => sum + (school['latest.programs.cip_4_digit']?.length ?? 0),
    0,
  );
}

describe('College Scorecard query', () => {
  it('asks for one CIP series at bachelor level with the fields the rows need', () => {
    const url = new URL(scorecardUrl(KEY, '11'));
    expect(url.origin + url.pathname).toBe('https://api.data.gov/ed/collegescorecard/v1/schools');
    expect(url.searchParams.get('api_key')).toBe(KEY);
    expect(url.searchParams.get('latest.programs.cip_4_digit.credential.level')).toBe('3');
    expect(url.searchParams.get('latest.programs.cip_4_digit.code__range')).toBe('1100..1199');
    expect(url.searchParams.get('per_page')).toBe('100');
    expect(url.searchParams.get('page')).toBe('0');
    const fields = url.searchParams.get('fields') ?? '';
    expect(fields).toContain('latest.cost.tuition.in_state');
    expect(fields).toContain('latest.cost.tuition.out_of_state');
    expect(fields).toContain('latest.programs.cip_4_digit.title');
  });

  it('omits the CIP range when no series matched, and pages by index', () => {
    const url = new URL(scorecardUrl(KEY, null, 1));
    expect(url.searchParams.get('latest.programs.cip_4_digit.code__range')).toBeNull();
    expect(url.searchParams.get('latest.programs.cip_4_digit.credential.level')).toBe('3');
    expect(url.searchParams.get('page')).toBe('1');
  });
});

describe('CIP → field matching', () => {
  it('maps the Finder’s English phrases to the right CIP series', () => {
    expect(matchCipSeries(['Computer Science'])).toEqual(['11']);
    expect(matchCipSeries(['Nursing'])).toEqual(['51']);
    expect(matchCipSeries(['Mathematics'])).toEqual(['27']);
    expect(matchCipSeries(['Business Administration'])[0]).toBe('52');
    expect(matchCipSeries(['History'])).toEqual(['54']);
    expect(matchCipSeries(['Mechanical Engineering'])[0]).toBe('14');
  });

  it('prefers the specific series over the broad one it also matches', () => {
    // "software engineering" is series 11 at a full score and "engineering" is 14 at half.
    expect(matchCipSeries(['Software Engineering'])[0]).toBe('11');
    expect(matchCipSeries(['Software Engineering'])).toContain('14');
  });

  it('matches two requested fields and ignores phrasing CIP cannot place', () => {
    expect(matchCipSeries(['Computer Science', 'Nursing'])).toEqual(['11', '51']);
    expect(matchCipSeries(['Quantum Basket Weaving'])).toEqual([]);
    expect(matchCipSeries([])).toEqual([]);
  });
});

describe('College Scorecard row mapping', () => {
  it('maps a recorded school and CIP programme to a listing row', () => {
    const row = mapScorecardProgram(FIRST, FIRST_PROGRAM, { fetchedAt: '2026-12-01' }) as ProgrammeRow;
    expect(row.source).toBe('scorecard');
    expect(row.sourceKey).toBe('100654:1101');
    expect(row.sourceUrl).toBe('https://collegescorecard.ed.gov/school/?100654');
    expect(row.title).toBe('Computer and Information Sciences, General');
    expect(row.degree).toBe("Bachelor's Degree");
    expect(row.university.name).toBe('Alabama A & M University');
    expect(row.university.website).toBe('https://www.aamu.edu/');
    expect(row.countryCode).toBe('US');
    expect(row.city).toBe('Normal');
    expect(row.fields).toEqual(['Computer and Information Sciences, General']);
    expect(row.languages).toEqual(['en']);
    expect(row.fetchedAt).toBe('2026-12-01');
    expect(row.tuition).toEqual({
      amount: 19318,
      currency: 'USD',
      period: 'year',
      asShown: 'US$ 19,318 out-of-state / US$ 10,558 in-state per year',
    });
  });

  it('keeps an official website that already has a scheme and adds one when it is missing', () => {
    const withScheme = SCHOOLS.find((school) => school['school.school_url']?.startsWith('https://'));
    expect(withScheme).toBeDefined();
    const auburn = SCHOOLS.find((school) => school.id === 100858) as ScorecardSchool;
    const row = mapScorecardProgram(auburn, FIRST_PROGRAM, { fetchedAt: '2026-12-01' }) as ProgrammeRow;
    expect(row.university.website).toBe('https://www.auburn.edu/');
  });

  it('rejects a programme without an id, a CIP code or a title, and any non-bachelor level', () => {
    expect(mapScorecardProgram({}, FIRST_PROGRAM, { fetchedAt: 'x' })).toBeNull();
    expect(mapScorecardProgram(FIRST, { ...FIRST_PROGRAM, code: '' }, { fetchedAt: 'x' })).toBeNull();
    expect(mapScorecardProgram(FIRST, { ...FIRST_PROGRAM, title: '' }, { fetchedAt: 'x' })).toBeNull();
    expect(
      mapScorecardProgram(
        FIRST,
        { ...FIRST_PROGRAM, credential: { level: 5, title: "Master's Degree" } },
        { fetchedAt: 'x' },
      ),
    ).toBeNull();
  });

  it('strips the full stop CIP titles carry', () => {
    expect(cipTitle('Computer Science.')).toBe('Computer Science');
    expect(cipTitle('  Computer  Science. ')).toBe('Computer Science');
    expect(cipTitle(undefined)).toBe('');
  });
});

describe('College Scorecard tuition', () => {
  it('publishes both figures and keeps the out-of-state one as the amount', () => {
    expect(scorecardTuition(10558, 19318)).toEqual({
      amount: 19318,
      currency: 'USD',
      period: 'year',
      asShown: 'US$ 19,318 out-of-state / US$ 10,558 in-state per year',
    });
  });

  it('reads a private institution’s single figure as both', () => {
    expect(scorecardTuition(18145, 18145)?.asShown).toBe(
      'US$ 18,145 per year (in-state and out-of-state)',
    );
    expect(scorecardTuition(18145, 18145)?.amount).toBe(18145);
  });

  it('falls back to the one published figure and ignores a reported 0', () => {
    expect(scorecardTuition(10558, null)?.asShown).toBe('US$ 10,558 in-state per year');
    expect(scorecardTuition(null, 19318)?.asShown).toBe('US$ 19,318 out-of-state per year');
    expect(scorecardTuition(0, 12000)?.amount).toBe(12000);
    expect(scorecardTuition(0, 0)).toBeUndefined();
    expect(scorecardTuition(undefined, null)).toBeUndefined();
  });
});

describe('College Scorecard adapter', () => {
  it('reads one page, maps every programme and reports the truncation', async () => {
    const fetch = new StubFetch(() => jsonResult(payload));
    const streamed: ProgrammeRow[] = [];
    const result = await adapter().list(query, fetch, { onRow: (row) => streamed.push(row) });

    expect(fetch.calls.length).toBe(1);
    expect(fetch.calls[0]?.url).toContain('code__range=1100..1199');
    expect(result.rows.length).toBe(programCount());
    expect(result.rows.length).toBe(17);
    // The register reports 1,480 institutions for the series; the recording holds 10.
    expect(result.total).toBe(1480);
    expect(result.truncated).toBe(true);
    expect(streamed.length).toBe(result.rows.length);
  });

  it('serves the 7-day cache without another request', async () => {
    const cache = new MemorySourceCache();
    const fetch = new StubFetch(() => jsonResult(payload));
    await adapter({ cache }).list(query, fetch);
    const second = await adapter({ cache }).list(query, fetch);
    expect(fetch.calls.length).toBe(1);
    expect(second.rows.length).toBe(17);
    expect(second.truncated).toBe(true);
  });

  it('never reports fewer matches than the rows it returns', async () => {
    const multi = SCHOOLS.find((school) => school.id === 100706) as ScorecardSchool;
    const small: ScorecardPayload = { metadata: { total: 1, page: 0, per_page: 100 }, results: [multi] };
    const fetch = new StubFetch(() => jsonResult(small));
    const result = await adapter().list(query, fetch);
    expect(result.rows.length).toBe(3);
    expect(result.total).toBe(3);
    expect(result.truncated).toBe(false);
  });

  it('asks once per matched series and dedupes the shared rows', async () => {
    const fetch = new StubFetch(() => jsonResult(payload));
    const result = await adapter().list({ ...query, fieldOfStudy: ['Computer Science', 'Nursing'] }, fetch);
    expect(fetch.calls.length).toBe(2);
    expect(fetch.calls[0]?.url).toContain('1100..1199');
    expect(fetch.calls[1]?.url).toContain('5100..5199');
    expect(result.rows.length).toBe(17);
  });

  it('caps the row list', async () => {
    const fetch = new StubFetch(() => jsonResult(payload));
    const result = await adapter().list(query, fetch);
    expect(result.rows.length).toBeLessThanOrEqual(SCORECARD_MAX_ROWS);
  });

  it('asks nothing outside the U.S.', async () => {
    const fetch = new StubFetch(() => jsonResult(payload));
    const result = await adapter().list({ ...query, scope: { kind: 'countries', codes: ['CA'] } }, fetch);
    expect(result).toEqual({ rows: [], total: 0, truncated: false });
    expect(fetch.calls.length).toBe(0);
  });

  it('skips the register with a clear reason when the user has no key', async () => {
    const fetch = new StubFetch(() => jsonResult(payload));
    await expect(adapter({ apiKey: null }).list(query, fetch)).rejects.toBeInstanceOf(ScorecardKeyError);
    await expect(adapter({ apiKey: null }).list(query, fetch)).rejects.toThrow(/api\.data\.gov/);
    expect(fetch.calls.length).toBe(0);
  });

  it('turns a rejected key into the same reason', async () => {
    const fetch = new StubFetch(() => jsonResult({ error: { code: 'API_KEY_MISSING' } }, '', 403));
    await expect(
      adapter().list(query, fetch),
    ).rejects.toThrow(/api\.data\.gov/);
  });

  it('reports a rate limit instead of retrying it', async () => {
    const fetch = new StubFetch(() => jsonResult({ error: { code: 'OVER_RATE_LIMIT' } }, '', 429));
    await expect(adapter().list(query, fetch)).rejects.toThrow(/rate limit/);
  });

  it('carries the College Scorecard credit and the U.S. country', () => {
    const instance = adapter();
    expect(instance.id).toBe('scorecard');
    expect(instance.countries).toEqual(['US']);
    expect(instance.credit).toBe(SCORECARD_CREDIT);
    expect(instance.credit).toContain('College Scorecard');
  });
});

describe('College Scorecard key loader', () => {
  it('reads SCORECARD_API_KEY, then DATA_GOV_API_KEY', () => {
    const before = {
      scorecard: process.env.SCORECARD_API_KEY,
      dataGov: process.env.DATA_GOV_API_KEY,
    };
    try {
      delete process.env.SCORECARD_API_KEY;
      delete process.env.DATA_GOV_API_KEY;
      expect(scorecardKeyFromEnv()).toBeNull();
      process.env.DATA_GOV_API_KEY = ' data-gov ';
      expect(scorecardKeyFromEnv()).toBe('data-gov');
      process.env.SCORECARD_API_KEY = 'scorecard';
      expect(scorecardKeyFromEnv()).toBe('scorecard');
    } finally {
      for (const [name, value] of [
        ['SCORECARD_API_KEY', before.scorecard],
        ['DATA_GOV_API_KEY', before.dataGov],
      ] as const) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });
});
