import { describe, expect, it } from 'bun:test';
import type { FetchPort, FetchResult, ProgrammeQuery, ProgrammeRow } from '../contracts';
import deBachelor from './fixtures/bp-search-de-bachelor.json';
import deComputerScience from './fixtures/bp-search-de-computer-science.json';
import programmeLd from './fixtures/bp-programme-12950-ld.json';
import ratesFixture from './fixtures/bp-currency-rates.json';
import {
  BP_MAX_ROWS,
  BP_SEARCH_URL,
  bachelorsportal,
  buildSearchFilters,
  createBachelorsportalAdapter,
  degreeFromFacts,
  fetchBpProgramme,
  formatAsShown,
  mapBpRow,
  mapProgrammePage,
  parseDurationMonths,
  queryCacheHash,
  type BpRow,
  type BpSearchResponse,
} from './bachelorsportal';
import { MemorySourceCache, hashString, isFresh, sqliteSourceCache, stableKey } from './cache';
import { countryCodeFromLocation, regionIdForContinent } from './countries';
import { matchDegreeTypes, matchDiscipline } from './disciplines';
import { createRatesProvider, parseRates, toEur } from './rates';

interface Call {
  url: string;
  init?: {
    method?: 'GET' | 'POST';
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  };
}

class StubFetch implements FetchPort {
  readonly calls: Call[] = [];
  readonly webviews: Array<{ url: string; script: string }> = [];

  constructor(
    private readonly respond: (call: Call, index: number) => FetchResult | Promise<FetchResult>,
    private readonly webviewHandler: (url: string, script: string) => string | Promise<string> = () =>
      'null',
  ) {}

  async http(url: string, init?: Call['init']): Promise<FetchResult> {
    const call = { url, init };
    this.calls.push(call);
    if (url.includes('currency.prtl.co')) {
      return {
        status: 200,
        url: 'https://currency.prtl.co/api/v1/rates',
        text: JSON.stringify(ratesFixture),
      };
    }
    return this.respond(call, this.calls.length - 1);
  }

  async webview(url: string, script: string): Promise<string> {
    this.webviews.push({ url, script });
    return this.webviewHandler(url, script);
  }
}

function jsonResponse(body: unknown, status = 200): FetchResult {
  return { status, url: 'https://omnisearch.bachelorsportal.com/api/search/programmes', text: JSON.stringify(body) };
}

function query(overrides: Partial<ProgrammeQuery> = {}): ProgrammeQuery {
  return {
    scope: { kind: 'countries', codes: ['DE'] },
    fieldOfStudy: ['Computer Science'],
    degreeKeywords: [],
    freeOnly: false,
    ...overrides,
  };
}

function searchCalls(fetch: StubFetch): Call[] {
  return fetch.calls.filter((call) => call.url === BP_SEARCH_URL);
}

function offsetOf(call: Call): number {
  const body = JSON.parse(call.init?.body ?? '{}') as { resultOffset?: number };
  return body.resultOffset ?? 0;
}

function clonePage(base: BpSearchResponse, offset: number, ids: string[]): BpSearchResponse {
  const rows = (base.results ?? []).slice(0, ids.length).map((row, index) => ({
    ...row,
    id: ids[index] ?? `${offset + index}`,
  }));
  return { ...base, results: rows };
}

describe('row mapping', () => {
  const rates = parseRates(ratesFixture, '2026-11-30T00:00:00.000Z');
  const first = (deBachelor.results as BpRow[])[0];

  it('normalises USD tuition to EUR and keeps the original', () => {
    const row = mapBpRow(first, {
      countryCode: 'DE',
      fields: ['Computer Science & IT'],
      fetchedAt: '2026-11-30T00:00:00.000Z',
      rates,
    });
    expect(row).not.toBeNull();
    expect(row?.tuition?.currency).toBe('EUR');
    expect(row?.tuition?.amount).toBeCloseTo(9600, 0);
    expect(row?.tuition?.asShown).toBe('10493.17 USD');
    expect(row?.tuition?.period).toBe('year');
  });

  it('maps degree, pace, attendance and duration from standard facts', () => {
    const row = mapBpRow(first, {
      countryCode: 'DE',
      fields: ['Computer Science & IT'],
      fetchedAt: 'x',
      rates,
    });
    expect(row?.degree).toBe('B.Eng.');
    expect(row?.pace).toBe('full_time');
    expect(row?.attendance).toBe('on_campus');
    expect(row?.durationMonths).toBe(42);
    expect(row?.city).toBe('München');
    expect(row?.countryCode).toBe('DE');
    expect(row?.fields).toEqual(['Computer Science & IT']);
    expect(row?.source).toBe('bachelorsportal');
    expect(row?.sourceKey).toBe('491799');
  });

  it('keeps a zero fee as 0 EUR rather than dropping it', () => {
    const zero = (deBachelor.results as BpRow[]).find((r) => r.tuition?.amount === 0);
    expect(zero).toBeDefined();
    const row = mapBpRow(zero as BpRow, { fields: [], fetchedAt: 'x', rates });
    expect(row?.tuition?.amount).toBe(0);
    expect(row?.tuition?.currency).toBe('EUR');
  });

  it('falls back to the published currency when no rate exists', () => {
    const row = mapBpRow(first, { fields: [], fetchedAt: 'x', rates: null });
    expect(row?.tuition?.currency).toBe('USD');
    expect(row?.tuition?.amount).toBeCloseTo(10493.1744, 3);
  });

  it('parses duration strings', () => {
    expect(parseDurationMonths('3½ years')).toBe(42);
    expect(parseDurationMonths('3.5 years')).toBe(42);
    expect(parseDurationMonths('18 months')).toBe(18);
    expect(parseDurationMonths('2 years 6 months')).toBe(30);
    expect(parseDurationMonths(undefined)).toBeUndefined();
  });

  it('formats the original amount', () => {
    expect(formatAsShown(21500, 'gbp')).toBe('21500 GBP');
    expect(formatAsShown(10493.1744, 'USD')).toBe('10493.17 USD');
  });
});

describe('filters and discipline matching', () => {
  it('maps Computer Science to discipline 24 and keeps the bachelor level', () => {
    expect(matchDiscipline('Computer Science')).toContain('24');
    expect(matchDiscipline('Law')).toContain('6');
    expect(matchDiscipline('Data Science')).toContain('282');
    expect(matchDiscipline('Software Engineering')).toContain('329');
    expect(matchDiscipline('software')).toContain('24');
  });

  it('builds the documented request filters for Germany + Computer Science', () => {
    const filters = buildSearchFilters(query());
    expect(filters).toContainEqual({ type: 'di', isIndexable: true, values: ['24'] });
    expect(filters).toContainEqual({ type: 'lv', isIndexable: true, values: ['bachelor'] });
    expect(filters).toContainEqual({ type: 'ci', isIndexable: true, values: ['DE'] });
  });

  it('uses the region facet for continents', () => {
    const filters = buildSearchFilters(query({ scope: { kind: 'continent', continent: 'Europe' }, fieldOfStudy: [] }));
    expect(filters).toContainEqual({ type: 'rg', isIndexable: true, values: ['1'] });
    expect(regionIdForContinent('Asia')).toBe('9');
  });

  it('maps only unambiguous degree abbreviations', () => {
    expect(matchDegreeTypes(['BSc Computer Science'])).toEqual(['bsc']);
    expect(matchDegreeTypes(['Bachelor of Engineering'])).toEqual(['beng']);
    expect(matchDegreeTypes(['Computer Science'])).toEqual([]);
  });

  it('hashes equal queries equally, regardless of order', () => {
    expect(hashString(stableKey({ a: 1, b: [2, 3] }))).toBe(hashString(stableKey({ b: [2, 3], a: 1 })));
    const a = queryCacheHash(query({ scope: { kind: 'countries', codes: ['DE', 'FR'] }, fieldOfStudy: ['Law', 'Computer Science'] }));
    const b = queryCacheHash(query({ scope: { kind: 'countries', codes: ['FR', 'DE'] }, fieldOfStudy: ['Computer Science', 'Law'] }));
    expect(a).toBe(b);
  });

  it('resolves country codes from BP location strings', () => {
    expect(countryCodeFromLocation('München, Germany')).toBe('DE');
    expect(countryCodeFromLocation('Colchester, United Kingdom')).toBe('GB');
    expect(countryCodeFromLocation('Online')).toBeUndefined();
  });
});

describe('paging, cap and truncation', () => {
  it('delivers the first page before requesting the next one and stops at 100 rows', async () => {
    const firstPage = deBachelor as BpSearchResponse;
    let rowsSeenAtFirstCall = 0;
    const fetch = new StubFetch((call) => {
      const offset = offsetOf(call);
      if (offset === 0) return jsonResponse(deBachelor);
      return jsonResponse(clonePage(firstPage, offset, Array.from({ length: 20 }, (_, i) => `${offset}-${i}`)));
    });
    const adapter = createBachelorsportalAdapter({ cache: new MemorySourceCache(), now: () => 1_800_000_000_000 });

    const result = await adapter.list(query(), fetch, {
      onRow: () => {
        if (searchCalls(fetch).length === 1) rowsSeenAtFirstCall += 1;
      },
    });

    expect(rowsSeenAtFirstCall).toBe(20);
    expect(searchCalls(fetch)).toHaveLength(5);
    expect(result.rows).toHaveLength(BP_MAX_ROWS);
    expect(result.total).toBe(495);
    expect(result.truncated).toBe(true);
  });

  it('fetches every page when the source has fewer than 100 rows', async () => {
    const base = deComputerScience as BpSearchResponse;
    const sizes = [20, 20, 20, 20, 18];
    let running = 0;
    const pages = base.pagesCount as number;
    expect(pages).toBe(5);
    const fetch = new StubFetch((call) => {
      const offset = offsetOf(call);
      const pageIndex = offset / 20;
      const size = sizes[pageIndex];
      const ids = Array.from({ length: size }, (_, i) => `row-${running + i}`);
      running += size;
      return jsonResponse(clonePage(base, offset, ids));
    });
    const adapter = createBachelorsportalAdapter({ cache: new MemorySourceCache(), now: () => 1_800_000_000_000 });
    const result = await adapter.list(query(), fetch);
    expect(result.rows).toHaveLength(98);
    expect(result.total).toBe(98);
    expect(result.truncated).toBe(false);
  });

  it('dedupes by BP id and reports truncation from the source total', async () => {
    const page = deComputerScience as BpSearchResponse;
    const duplicate = { ...(page.results as BpRow[])[0], id: 'same' };
    const second = { ...(page.results as BpRow[])[1], id: 'other' };
    const fetch = new StubFetch(() => jsonResponse({ ...page, results: [duplicate, duplicate, second], totalResultsCount: 98 }));
    const adapter = createBachelorsportalAdapter({ cache: new MemorySourceCache(), now: () => 1_800_000_000_000 });
    const result = await adapter.list(query(), fetch);
    expect(result.rows).toHaveLength(2);
    expect(result.truncated).toBe(true);
  });

  it('applies freeOnly locally and leaves paid rows out', async () => {
    const page = deBachelor as BpSearchResponse;
    const fetch = new StubFetch(() => jsonResponse(page));
    const adapter = createBachelorsportalAdapter({ cache: new MemorySourceCache(), now: () => 1_800_000_000_000 });
    const paid = await adapter.list(query({ fieldOfStudy: [], freeOnly: false }), fetch);
    const free = await adapter.list(query({ fieldOfStudy: [], freeOnly: true }), new StubFetch(() => jsonResponse(page)));
    expect(free.rows.length).toBeLessThan(paid.rows.length);
    expect(free.rows.every((r) => r.tuition?.amount === 0)).toBe(true);
  });

  it('never streams a paid row through onRow for a free-only search', async () => {
    const page = deBachelor as BpSearchResponse;
    const adapter = createBachelorsportalAdapter({
      cache: new MemorySourceCache(),
      now: () => 1_800_000_000_000,
    });
    const streamed: ProgrammeRow[] = [];
    const result = await adapter.list(
      query({ fieldOfStudy: [], freeOnly: true }),
      new StubFetch(() => jsonResponse(page)),
      { onRow: (row) => streamed.push(row) },
    );
    expect(streamed.length).toBeGreaterThan(0);
    expect(streamed.every((r) => r.tuition?.amount === 0)).toBe(true);
    // The streamed rows are exactly the rows the caller ends up with, in order.
    expect(streamed).toEqual(result.rows);
  });
});

describe('cache', () => {
  it('serves a repeated query without any network call and streams cached rows', async () => {
    const cache = new MemorySourceCache();
    const adapter = createBachelorsportalAdapter({ cache, now: () => 1_800_000_000_000 });
    const first = new StubFetch(() => jsonResponse(deComputerScience));
    const a = await adapter.list(query(), first);
    expect(searchCalls(first)).toHaveLength(5);

    const second = new StubFetch(() => {
      throw new Error('network must not be used');
    });
    let streamed = 0;
    const b = await adapter.list(query(), second, { onRow: () => (streamed += 1) });
    expect(second.calls).toHaveLength(0);
    expect(streamed).toBe(a.rows.length);
    expect(b.rows).toEqual(a.rows);
    expect(b.total).toBe(a.total);
  });

  it('refetches after 7 days', async () => {
    let clock = 1_800_000_000_000;
    const cache = new MemorySourceCache();
    const adapter = createBachelorsportalAdapter({ cache, now: () => clock });
    const first = new StubFetch(() => jsonResponse(deComputerScience));
    await adapter.list(query(), first);
    clock += 8 * 24 * 60 * 60 * 1000;
    const second = new StubFetch(() => jsonResponse(deComputerScience));
    await adapter.list(query(), second);
    expect(second.calls.length).toBeGreaterThan(0);
  });

  it('wires the app adapter to the SQLite cache', async () => {
    // The production instance must survive a restart, so it uses `source_cache` (migration 009),
    // not the in-memory map.
    let asked = false;
    const original = sqliteSourceCache.get;
    sqliteSourceCache.get = async () => {
      asked = true;
      return null;
    };
    try {
      await bachelorsportal.list(
        query({ fieldOfStudy: [] }),
        new StubFetch(() => jsonResponse(deComputerScience)),
      );
    } finally {
      sqliteSourceCache.get = original;
    }
    expect(asked).toBe(true);
  });

  it('treats malformed or old timestamps as stale', () => {
    expect(isFresh('not-a-date', Date.now())).toBe(false);
    expect(isFresh(new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString(), Date.now())).toBe(false);
    expect(isFresh(new Date().toISOString(), Date.now())).toBe(true);
  });
});

describe('abort', () => {
  it('rejects before any request when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const fetch = new StubFetch(() => jsonResponse(deBachelor));
    const adapter = createBachelorsportalAdapter({ cache: new MemorySourceCache(), now: () => Date.now() });
    await expect(adapter.list(query(), fetch, { signal: controller.signal })).rejects.toThrow();
    expect(fetch.calls).toHaveLength(0);
  });

  it('stops between pages when aborted', async () => {
    const controller = new AbortController();
    const fetch = new StubFetch((call) => {
      if (offsetOf(call) === 20) controller.abort();
      return jsonResponse(deBachelor);
    });
    const adapter = createBachelorsportalAdapter({ cache: new MemorySourceCache(), now: () => Date.now() });
    await expect(adapter.list(query(), fetch, { signal: controller.signal })).rejects.toThrow();
    expect(fetch.calls.length).toBeLessThanOrEqual(5);
  });
});

describe('currency rates', () => {
  it('parses the BP rate table and converts to EUR', () => {
    const rates = parseRates(ratesFixture, '2026-11-30T00:00:00.000Z');
    expect(rates.base).toBe('EUR');
    expect(rates.quotes.USD).toBeCloseTo(1.093039, 6);
    expect(toEur(10493.1744, 'USD', rates)).toBeCloseTo(9600, 3);
    expect(toEur(100, 'EUR', rates)).toBe(100);
    expect(toEur(100, 'ZZZ', rates)).toBeNull();
  });

  it('caches the rate request for 24 h', async () => {
    let now = Date.parse('2026-11-30T00:00:00.000Z');
    const provider = createRatesProvider({ now: () => now });
    const fetch = new StubFetch(() => ({
      status: 200,
      url: 'https://currency.prtl.co/api/v1/rates',
      text: JSON.stringify(ratesFixture),
    }));
    await provider.get(fetch);
    await provider.get(fetch);
    expect(fetch.calls).toHaveLength(1);
    now += 25 * 60 * 60 * 1000;
    await provider.get(fetch);
    expect(fetch.calls).toHaveLength(2);
  });
});

describe('programme page', () => {
  it('maps the JSON-LD Course (fees in the original currency)', () => {
    const row = mapProgrammePage(
      { href: 'https://www.bachelorsportal.com/studies/12950/criminology.html', jsonLd: [programmeLd] },
      'https://www.bachelorsportal.com/studies/12950/criminology.html',
      '2026-11-30T00:00:00.000Z',
    );
    expect(row.title).toBe('Criminology');
    expect(row.degree).toBe('B.A.');
    expect(row.university.name).toBe('University of Essex');
    expect(row.university.sourceUrl).toContain('/universities/620/');
    expect(row.countryCode).toBe('GB');
    expect(row.city).toBe('Colchester');
    expect(row.tuition).toEqual({
      amount: 21500,
      currency: 'GBP',
      period: 'year',
      asShown: '21500 GBP',
    });
    expect(row.durationMonths).toBe(36);
    expect(row.startDates).toEqual(['2027-10-08']);
    expect(row.attendance).toBe('on_campus');
    expect(row.sourceKey).toBe('12950');
  });

  it('falls back to the Highlights block when JSON-LD is absent', () => {
    const row = mapProgrammePage(
      {
        href: 'https://www.bachelorsportal.com/studies/12950/criminology.html',
        title: 'Criminology B.A. at University of Essex | Bachelorsportal',
        facts: [
          { label: 'Tuition fee', value: '289,068 SEK / year', amount: 21500, currency: 'GBP', period: null },
          { label: 'Duration', value: '3 years' },
          { label: 'Start date', value: 'Oct 2027' },
          { label: 'Apply date', value: 'Jun 2027' },
          { label: 'Campus location', value: 'Colchester, United Kingdom' },
          { label: 'Taught in', value: 'English' },
        ],
        breadcrumbs: ['Home', 'Programmes', 'Criminology', 'University of Essex', 'United Kingdom'],
      },
      'https://www.bachelorsportal.com/studies/12950/criminology.html',
    );
    expect(row.title).toBe('Criminology B.A.');
    expect(row.tuition?.amount).toBe(21500);
    expect(row.tuition?.currency).toBe('GBP');
    expect(row.durationMonths).toBe(36);
    expect(row.languages).toEqual(['en']);
    expect(row.countryCode).toBe('GB');
    expect(row.applyDeadlineText).toBe('Jun 2027');
    expect(row.fields).toEqual(['Criminology']);
  });

  it('fetches through fetch.webview', async () => {
    const fetch = new StubFetch(() => jsonResponse({}), () =>
      JSON.stringify({
        href: 'https://www.bachelorsportal.com/studies/12950/criminology.html',
        jsonLd: [programmeLd],
      }),
    );
    const row = await fetchBpProgramme('https://www.bachelorsportal.com/studies/12950/criminology.html', fetch);
    expect(fetch.webviews).toHaveLength(1);
    expect(row.title).toBe('Criminology');
  });

  it('reads a degree from a standard fact', () => {
    expect(degreeFromFacts({ standardFacts: [{ value: 'B.Sc.', items: ['B.Sc.'] }] })).toBe('B.Sc.');
  });
});
