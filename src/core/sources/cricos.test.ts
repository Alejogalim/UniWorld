import { describe, expect, it } from 'bun:test';
import type { ProgrammeQuery, ProgrammeRow } from '../contracts';
import {
  CRICOS_MAX_ROWS,
  createCricosAdapter,
  cricosCountSql,
  cricosPageSql,
  cricosWhere,
  mapCricosRow,
  parseAud,
} from './cricos';
import { MemorySourceCache } from './cache';
import courses from './fixtures/cricos-courses-it.json';
import count from './fixtures/cricos-count-it.json';
import { StubFetch, jsonResult, stubRates } from './testing';

const query: ProgrammeQuery = {
  scope: { kind: 'countries', codes: ['AU'] },
  fieldOfStudy: ['Computer Science'],
  degreeKeywords: [],
  freeOnly: false,
};

const NOW = Date.parse('2026-11-30T10:00:00.000Z');
const RECORDS = courses.result.records;
const TOTAL = Number(count.result.records[0].n);

function adapter(cache = new MemorySourceCache()) {
  return createCricosAdapter({ cache, now: () => NOW, rates: stubRates() });
}

function respond(url: string) {
  return url.includes('count') ? jsonResult(count) : jsonResult(courses);
}

describe('CRICOS query', () => {
  it('restricts to bachelor AQF levels, current courses and the ASCED broad field', () => {
    const where = cricosWhere(query);
    expect(where).toContain(`c."Course Level" IN ('Bachelor Degree','Bachelor Honours Degree')`);
    expect(where).toContain(`c."Expired" = 'No'`);
    expect(where).toContain(`c."Field of Education 1 Broad Field" IN ('02 - Information Technology')`);
  });

  it('omits the field filter when the query names no field', () => {
    expect(cricosWhere({ ...query, fieldOfStudy: [] })).not.toContain('Broad Field');
  });

  it('joins city and provider website in one page query, one row per course', () => {
    const sql = cricosPageSql(cricosWhere(query));
    expect(sql).toContain('DISTINCT ON (c."CRICOS Course Code")');
    expect(sql).toContain('LEFT JOIN');
    expect(sql).toContain('"Location City"');
    expect(sql).toContain('"Website"');
    expect(sql).toContain('LIMIT 100 OFFSET 0');
  });

  it('counts with the same predicate', () => {
    expect(cricosCountSql(cricosWhere(query))).toContain('count(*) AS n');
  });
});

describe('CRICOS row mapping', () => {
  it('maps a recorded course: ASCED fields, city, AQF degree and annual AUD tuition', () => {
    const row = mapCricosRow(RECORDS[0], { fetchedAt: '2026-11-30', rates: null }) as ProgrammeRow;
    expect(row.source).toBe('cricos');
    expect(row.sourceKey).toBe('001604G');
    expect(row.sourceUrl).toBe('https://www.newcastle.edu.au');
    expect(row.title).toBe('Bachelor of Computer Science');
    expect(row.degree).toBe('Bachelor');
    expect(row.university.name).toBe('The University of Newcastle (UoN)');
    expect(row.university.website).toBe('https://www.newcastle.edu.au');
    expect(row.countryCode).toBe('AU');
    expect(row.city).toBe('Callaghan');
    expect(row.fields).toEqual(['Information Technology', 'Computer Science']);
    expect(row.durationMonths).toBe(36);
    expect(row.languages).toEqual(['en']);
    expect(row.attendance).toBe('on_campus');
    // Without a rate table the published AUD figure is kept, annualised over the course length.
    expect(row.tuition?.currency).toBe('AUD');
    expect(row.tuition?.period).toBe('year');
    expect(row.tuition?.asShown).toBe('AUD 138458.00 total over 156 weeks');
    const years = 156 / 52.143;
    expect(row.tuition?.amount).toBeCloseTo(138458 / years, 2);
  });

  it('converts the annual figure to EUR when a rate table is available', () => {
    const row = mapCricosRow(RECORDS[0], {
      fetchedAt: '2026-11-30',
      rates: { base: 'EUR', quotes: { AUD: 1.65 }, fetchedAt: '2026-11-30' },
    }) as ProgrammeRow;
    const years = 156 / 52.143;
    expect(row.tuition?.currency).toBe('EUR');
    expect(row.tuition?.amount).toBeCloseTo(138458 / years / 1.65, 2);
    expect(row.tuition?.asShown).toBe('AUD 138458.00 total over 156 weeks');
  });

  it('parses CRICOS money and field codes', () => {
    expect(parseAud('$138,458.00')).toBe(138458);
    expect(parseAud('$0.00')).toBe(0);
    expect(parseAud(undefined)).toBeUndefined();
  });

  it('rejects a course without a code', () => {
    expect(mapCricosRow({ ...RECORDS[0], code: '' }, { fetchedAt: 'x', rates: null })).toBeNull();
  });
});

describe('CRICOS adapter', () => {
  it('issues the page and the count in parallel and reports honest truncation', async () => {
    const fetch = new StubFetch((call) => respond(call.url));
    const rows: ProgrammeRow[] = [];
    const result = await adapter().list(query, fetch, { onRow: (row) => rows.push(row) });

    expect(fetch.calls.length).toBe(2);
    expect(fetch.calls.filter((call) => call.url.includes('count')).length).toBe(1);
    expect(result.total).toBe(TOTAL);
    expect(result.rows.length).toBe(RECORDS.length);
    expect(result.truncated).toBe(true); // 407 matches, one page of 5 recorded
    expect(rows.length).toBe(result.rows.length);
    expect(result.rows.length).toBeLessThanOrEqual(CRICOS_MAX_ROWS);
  });

  it('serves the second call from cache with no network traffic', async () => {
    const cache = new MemorySourceCache();
    const start = adapter(cache);
    await start.list(query, new StubFetch((call) => respond(call.url)));
    const second = new StubFetch(() => {
      throw new Error('cache miss');
    });
    const result = await start.list(query, second);
    expect(second.calls.length).toBe(0);
    expect(result.total).toBe(TOTAL);
  });

  it('does not call the network for a scope without Australia', async () => {
    const fetch = new StubFetch(() => {
      throw new Error('no call expected');
    });
    const result = await adapter().list({ ...query, scope: { kind: 'countries', codes: ['FR'] } }, fetch);
    expect(fetch.calls.length).toBe(0);
    expect(result.rows).toEqual([]);
  });

  it('fails loudly when the datastore rejects the query', async () => {
    const fetch = new StubFetch(() => jsonResult({ success: false, error: 'bad sql' }));
    await expect(adapter().list(query, fetch)).rejects.toThrow('CRICOS datastore rejected the query');
  });
});
