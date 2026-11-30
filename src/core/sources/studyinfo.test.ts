import { describe, expect, it } from 'bun:test';
import type { ProgrammeQuery, ProgrammeRow } from '../contracts';
import {
  STUDYINFO_MAX_ROWS,
  createStudyinfoAdapter,
  mapStudyinfoToteutus,
  monthsFromCredits,
  studyinfoUrl,
} from './studyinfo';
import { MemorySourceCache } from './cache';
import fixture from './fixtures/studyinfo-bachelor-ict.json';
import { StubFetch, jsonResult } from './testing';

const query: ProgrammeQuery = {
  scope: { kind: 'countries', codes: ['FI'] },
  fieldOfStudy: ['Computer Science'],
  degreeKeywords: [],
  freeOnly: false,
};

const NOW = Date.parse('2026-11-30T10:00:00.000Z');
const ROWS = fixture.hits.reduce((sum, hit) => sum + (hit.toteutukset?.length ?? 0), 0);

function adapter(cache = new MemorySourceCache()) {
  return createStudyinfoAdapter({ cache, now: () => NOW });
}

describe('Studyinfo query', () => {
  it('asks for bachelor-level types, the ISCED-F field and the student\'s languages', () => {
    const url = new URL(studyinfoUrl({ ...query, languages: ['en'] }));
    expect(url.searchParams.get('lng')).toBe('en');
    expect(url.searchParams.get('koulutustyyppi')).toBe('kandi,kandi-ja-maisteri,amk-alempi');
    expect(url.searchParams.get('koulutusala')).toBe(
      'kansallinenkoulutusluokitus2016koulutusalataso1_06',
    );
    expect(url.searchParams.get('opetuskieli')).toBe('oppilaitoksenopetuskieli_4');
    expect(url.searchParams.get('size')).toBe('25');
  });

  it('sends no field or language filter when the query has none', () => {
    const url = new URL(studyinfoUrl({ ...query, fieldOfStudy: [] }));
    expect(url.searchParams.get('koulutusala')).toBeNull();
    expect(url.searchParams.get('opetuskieli')).toBeNull();
  });
});

describe('Studyinfo row mapping', () => {
  it('maps one implementation: provider, municipality, degree and ECTS-based length', () => {
    const hit = fixture.hits[0];
    const row = mapStudyinfoToteutus(hit, hit.toteutukset[0], {
      fetchedAt: '2026-11-30',
      fields: ['Information and Communication Technologies'],
    }) as ProgrammeRow;
    expect(row.source).toBe('studyinfo');
    expect(row.sourceKey).toBe('1.2.246.562.17.00000000000000042381');
    expect(row.sourceUrl).toBe(
      'https://opintopolku.fi/konfo/en/toteutus/1.2.246.562.17.00000000000000042381',
    );
    expect(row.title).toBe('Bachelor of Business Administration (BBA), Business Information Technology');
    expect(row.degree).toBe('Bachelor (UAS)');
    expect(row.university.name).toBe('Laurea University of Applied Sciences');
    expect(row.countryCode).toBe('FI');
    expect(row.city).toBe('Vantaa');
    expect(row.fields).toEqual(['Information and Communication Technologies']);
    expect(row.tuition).toBeUndefined();
    expect(row.durationMonths).toBe(42); // 210 ECTS
  });

  it('leaves the length of an integrated 3+2 programme undefined', () => {
    const row = mapStudyinfoToteutus(
      { ...fixture.hits[0], koulutustyyppi: 'kandi-ja-maisteri', opintojenLaajuusNumero: 300 },
      fixture.hits[0].toteutukset[0],
      { fetchedAt: 'x', fields: [] },
    ) as ProgrammeRow;
    expect(row.durationMonths).toBeUndefined();
  });

  it('derives months from credits at 60 ECTS per year', () => {
    expect(monthsFromCredits(180)).toBe(36);
    expect(monthsFromCredits(240)).toBe(48);
    expect(monthsFromCredits(null)).toBeUndefined();
  });

  it('rejects an implementation without an id', () => {
    expect(
      mapStudyinfoToteutus(fixture.hits[0], { ...fixture.hits[0].toteutukset[0], toteutusOid: '' }, {
        fetchedAt: 'x',
        fields: [],
      }),
    ).toBeNull();
  });
});

describe('Studyinfo adapter', () => {
  it('returns one row per implementation and is not truncated when the register ends', async () => {
    const fetch = new StubFetch(() => jsonResult(fixture));
    const rows: ProgrammeRow[] = [];
    const result = await adapter().list(query, fetch, { onRow: (row) => rows.push(row) });

    expect(fetch.calls.length).toBe(1); // 4 hits < page size 25 → single page
    expect(result.rows.length).toBe(ROWS);
    expect(result.total).toBe(22);
    expect(result.truncated).toBe(false);
    expect(rows.length).toBe(ROWS);
    expect(result.rows.length).toBeLessThanOrEqual(STUDYINFO_MAX_ROWS);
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
    expect(result.rows.length).toBe(ROWS);
  });

  it('does not call the network for a scope without Finland', async () => {
    const fetch = new StubFetch(() => {
      throw new Error('no call expected');
    });
    const result = await adapter().list({ ...query, scope: { kind: 'countries', codes: ['SE'] } }, fetch);
    expect(fetch.calls.length).toBe(0);
    expect(result.rows).toEqual([]);
  });

  it('fails loudly on a non-200 response', async () => {
    const fetch = new StubFetch(() => jsonResult({}, '', 503));
    await expect(adapter().list(query, fetch)).rejects.toThrow('Studyinfo search failed (503)');
  });
});
