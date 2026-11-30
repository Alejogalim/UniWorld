import { describe, expect, it } from 'bun:test';
import type { ProgrammeQuery, ProgrammeRow } from '../contracts';
import {
  DAAD_MAX_ROWS,
  createDaadAdapter,
  daadUrl,
  degreeFromDaadName,
  mapDaadCourse,
  parseDaadTuition,
} from './daad';
import { MemorySourceCache } from './cache';
import fixture from './fixtures/daad-bachelor-cs.json';
import { STUB_RATES, StubFetch, jsonResult, stubRates } from './testing';

const query: ProgrammeQuery = {
  scope: { kind: 'countries', codes: ['DE'] },
  fieldOfStudy: ['Computer Science'],
  degreeKeywords: [],
  freeOnly: false,
};

const NOW = Date.parse('2026-11-30T10:00:00.000Z');

function adapter(cache = new MemorySourceCache()) {
  return createDaadAdapter({ cache, now: () => NOW, rates: stubRates() });
}

describe('DAAD query', () => {
  it('asks for bachelor degrees, the mapped subject group and the student\'s languages', () => {
    const url = new URL(daadUrl({ ...query, languages: ['en'] }));
    // `q` ANDs with the group and can zero it, so it is only sent when no group maps.
    expect(url.searchParams.get('q')).toBeNull();
    expect(url.searchParams.get('limit')).toBe('20');
    expect(url.searchParams.get('offset')).toBe('0');
    expect(url.searchParams.getAll('degree[]')).toEqual(['1']);
    expect(url.searchParams.getAll('subjectGroup[]')).toEqual(['193']);
    expect(url.searchParams.getAll('lang[]')).toEqual(['2']);
  });

  it('falls back to the free-text query only when no subject group maps', () => {
    const url = new URL(daadUrl({ ...query, fieldOfStudy: ['Quantum Basket Weaving'] }));
    expect(url.searchParams.get('q')).toBe('Quantum Basket Weaving');
    expect(url.searchParams.getAll('subjectGroup[]')).toEqual([]);
    expect(url.searchParams.getAll('degree[]')).toEqual(['1']);
  });

  it('pages by offset', () => {
    expect(new URL(daadUrl(query, 40)).searchParams.get('offset')).toBe('40');
  });
});

describe('DAAD money', () => {
  it('reads "No tuition fees" as zero', () => {
    const money = parseDaadTuition('No tuition fees', null);
    expect(money?.amount).toBe(0);
    expect(money?.currency).toBe('EUR');
  });

  it('keeps the published currency and period when the string states them', () => {
    const money = parseDaadTuition('1,500 EUR / semester', null);
    expect(money?.amount).toBe(1500);
    expect(money?.currency).toBe('EUR');
    expect(money?.period).toBe('semester');
    expect(money?.asShown).toBe('1,500 EUR / semester');
  });

  it('does not guess a currency for a bare figure', () => {
    expect(parseDaadTuition('19,125', null)).toBeUndefined();
    expect(parseDaadTuition('Tuition varies', null)).toBeUndefined();
    expect(parseDaadTuition(undefined, null)).toBeUndefined();
  });

  it('reads grouped thousands with and without decimals', () => {
    // Baden-Württemberg's non-EU fee, as the German display groups it.
    expect(parseDaadTuition('1.500 € / semester', null)?.amount).toBe(1500);
    expect(parseDaadTuition('1.500,00 € / semester', null)?.amount).toBe(1500);
    expect(parseDaadTuition('1,500.00 EUR / year', null)?.amount).toBe(1500);
  });

  it('converts a stated foreign currency to EUR when rates are available', () => {
    const money = parseDaadTuition('US$ 20,000 per year', STUB_RATES);
    expect(money?.currency).toBe('EUR');
    expect(money?.amount).toBeCloseTo(20000 / 1.1, 2);
    expect(money?.asShown).toBe('US$ 20,000 per year');
  });
});

describe('DAAD row mapping', () => {
  it('maps a recorded course: academy, city, subject, duration and language', () => {
    const row = mapDaadCourse(fixture.courses[0], { fetchedAt: '2026-11-30', rates: null }) as ProgrammeRow;
    expect(row.source).toBe('daad');
    expect(row.sourceKey).toBe('7666');
    expect(row.sourceUrl).toBe(
      'https://www2.daad.de/deutschland/studienangebote/international-programmes/en/detail/7666/',
    );
    expect(row.title).toBe('Applied Artificial Intelligence (AAI)');
    expect(row.university.name).toBe('Rosenheim Technical University of Applied Sciences');
    expect(row.countryCode).toBe('DE');
    expect(row.city).toBe('Rosenheim');
    expect(row.fields).toEqual(['Applied Computer Science']);
    expect(row.tuition).toBeUndefined(); // "Tuition varies"
    expect(row.durationMonths).toBe(42); // 7 semesters
    expect(row.languages).toEqual(['en']);
    expect(row.startDates).toEqual(['Winter semester']);
  });

  it('reads the award out of the course name', () => {
    expect(degreeFromDaadName('Artificial Intelligence BSc')).toBe('B.Sc.');
    expect(degreeFromDaadName('Agribusiness BA')).toBe('B.A.');
    expect(degreeFromDaadName('Applied Informatics')).toBeUndefined();
  });

  it('rejects a course without an id', () => {
    expect(mapDaadCourse({ ...fixture.courses[0], id: undefined }, { fetchedAt: 'x', rates: null })).toBeNull();
  });
});

describe('DAAD adapter', () => {
  it('reads one page and reports the register total', async () => {
    const fetch = new StubFetch(() => jsonResult(fixture));
    const rows: ProgrammeRow[] = [];
    const result = await adapter().list(query, fetch, { onRow: (row) => rows.push(row) });

    expect(fetch.calls.length).toBe(1); // 5 courses < page size 20
    expect(result.rows.length).toBe(fixture.courses.length);
    expect(result.total).toBe(41);
    expect(result.truncated).toBe(true);
    expect(rows.length).toBe(result.rows.length);
    expect(result.rows.length).toBeLessThanOrEqual(DAAD_MAX_ROWS);
  });

  it('serves the second call from cache with no network traffic', async () => {
    const cache = new MemorySourceCache();
    const start = adapter(cache);
    await start.list(query, new StubFetch(() => jsonResult(fixture)));
    const second = new StubFetch(() => {
      throw new Error('cache miss');
    });
    const result = await start.list(query, second);
    expect(second.calls.length).toBe(0);
    expect(result.total).toBe(41);
  });

  it('does not call the network for a scope without Germany', async () => {
    const fetch = new StubFetch(() => {
      throw new Error('no call expected');
    });
    const result = await adapter().list({ ...query, scope: { kind: 'countries', codes: ['AT'] } }, fetch);
    expect(fetch.calls.length).toBe(0);
    expect(result.rows).toEqual([]);
  });

  it('fails loudly on a non-200 response', async () => {
    const fetch = new StubFetch(() => jsonResult({}, '', 403));
    await expect(adapter().list(query, fetch)).rejects.toThrow(
      'DAAD International Programmes failed (403)',
    );
  });
});
