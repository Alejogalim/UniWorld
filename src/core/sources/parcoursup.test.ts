import { describe, expect, it } from 'bun:test';
import type { ProgrammeQuery, ProgrammeRow } from '../contracts';
import {
  PARCOURSUP_MAX_ROWS,
  PARCOURSUP_RECORDS_URL,
  createParcoursupAdapter,
  mapParcoursupRecord,
  parcoursupUrl,
  parcoursupWhere,
} from './parcoursup';
import { MemorySourceCache } from './cache';
import fixture from './fixtures/parcoursup-licence-cs.json';
import { StubFetch, jsonResult } from './testing';

const query: ProgrammeQuery = {
  scope: { kind: 'countries', codes: ['FR'] },
  fieldOfStudy: ['Computer Science'],
  degreeKeywords: [],
  freeOnly: false,
};

const NOW = Date.parse('2026-11-30T10:00:00.000Z');

function adapter(cache = new MemorySourceCache()) {
  return createParcoursupAdapter({ cache, now: () => NOW });
}

describe('Parcoursup query', () => {
  it('filters the 2026/2027 session and the bachelor-level formation types', () => {
    const where = parcoursupWhere(query);
    expect(where).toContain('annee="2026"');
    expect(where).toContain('tf in (');
    expect(where).toContain('"Licence"');
    expect(where).toContain('"BUT"');
    // Excluded diploma types must not appear in the allowlist.
    expect(where).not.toContain('"BTS - BTSA - BTSM"');
    expect(where).not.toContain('"CPGE"');
    expect(where).not.toContain('"DUT"');
  });

  it('maps the English field to French mention keywords searched in both fl and nm', () => {
    const where = parcoursupWhere(query);
    expect(where).toContain('search(fl, "informatique")');
    expect(where).toContain('search(nm, "informatique")');
    // Multi-word French keywords are searched as phrases.
    expect(where).toContain('search(fl, "systeme d information")');
  });

  it('omits the field clause when the query names no field', () => {
    const where = parcoursupWhere({ ...query, fieldOfStudy: [] });
    expect(where).not.toContain('search(');
  });

  it('builds a records URL with select, limit and the encoded where', () => {
    const url = parcoursupUrl(query);
    expect(url.startsWith(PARCOURSUP_RECORDS_URL)).toBe(true);
    const params = new URL(url).searchParams;
    expect(params.get('limit')).toBe('100');
    expect(params.get('offset')).toBe('0');
    expect(params.get('select')).toContain('gta');
    expect(params.get('where')).toContain('annee="2026"');
  });
});

describe('Parcoursup row mapping', () => {
  it('maps a recorded record: mentions, establishment, city, degree and fixed duration', () => {
    const row = mapParcoursupRecord(fixture.results[0], { fetchedAt: '2026-11-30' }) as ProgrammeRow;
    expect(row.source).toBe('parcoursup');
    expect(row.sourceKey).toBe('51670');
    expect(row.sourceUrl).toContain('dossierappel.parcoursup.fr');
    expect(row.title.startsWith('Licence - Double diplôme')).toBe(true);
    expect(row.degree).toBe('Licence');
    expect(row.university.name).toBe('IAE Paris-Est');
    expect(row.university.sourceUrl).toBe('https://www.iae-paris-est.fr/fr');
    expect(row.countryCode).toBe('FR');
    expect(row.city).toBe('Créteil');
    expect(row.fields).toEqual(['Gestion']);
    expect(row.tuition).toBeUndefined();
    expect(row.durationMonths).toBe(36);
    expect(row.languages).toEqual(['fr']);
    expect(row.attendance).toBe('on_campus');
    expect(row.fetchedAt).toBe('2026-11-30');
  });

  it('strips the mention level prefix from every mention label', () => {
    const row = mapParcoursupRecord(
      { ...fixture.results[0], fl: ['L1 - Informatique', 'BUT - Cybersécurité', 'L2 - Mathématiques'] },
      { fetchedAt: '2026-11-30' },
    ) as ProgrammeRow;
    expect(row.fields).toEqual(['Informatique', 'Cybersécurité', 'Mathématiques']);
  });

  it('rejects a record without a formation code', () => {
    expect(mapParcoursupRecord({ ...fixture.results[0], gta: null }, { fetchedAt: 'x' })).toBeNull();
  });
});

describe('Parcoursup adapter', () => {
  it('returns a page with the register total and honest truncation', async () => {
    const fetch = new StubFetch(() => jsonResult(fixture, PARCOURSUP_RECORDS_URL));
    const rows: ProgrammeRow[] = [];
    const result = await adapter().list(query, fetch, { onRow: (row) => rows.push(row) });

    expect(fetch.calls.length).toBe(1);
    expect(result.rows.length).toBe(fixture.results.length);
    expect(result.total).toBe(538);
    expect(result.truncated).toBe(true);
    expect(rows.length).toBe(result.rows.length);
    expect(result.rows.length).toBeLessThanOrEqual(PARCOURSUP_MAX_ROWS);
    expect(result.rows.map((row) => row.sourceKey)).toEqual(
      fixture.results.map((record) => record.gta),
    );
  });

  it('serves the second call from the 7-day cache without any network request', async () => {
    const cache = new MemorySourceCache();
    const start = adapter(cache);
    const first = new StubFetch(() => jsonResult(fixture));
    await start.list(query, first);
    const second = new StubFetch(() => {
      throw new Error('cache miss');
    });
    const result = await start.list(query, second);
    expect(second.calls.length).toBe(0);
    expect(result.rows.length).toBe(fixture.results.length);
    expect(result.total).toBe(538);
  });

  it('does not touch the network when the scope excludes France', async () => {
    const fetch = new StubFetch(() => {
      throw new Error('no call expected');
    });
    const result = await adapter().list({ ...query, scope: { kind: 'countries', codes: ['DE'] } }, fetch);
    expect(fetch.calls.length).toBe(0);
    expect(result.rows).toEqual([]);
    expect(result.total).toBe(0);
  });

  it('honours an abort signal before the request', async () => {
    const fetch = new StubFetch(() => jsonResult(fixture));
    const controller = new AbortController();
    controller.abort();
    await expect(adapter().list(query, fetch, { signal: controller.signal })).rejects.toThrow(
      'Aborted',
    );
    expect(fetch.calls.length).toBe(0);
  });

  it('fails loudly on a non-200 response', async () => {
    const fetch = new StubFetch(() => jsonResult({}, '', 500));
    await expect(adapter().list(query, fetch)).rejects.toThrow('Parcoursup cartographie failed (500)');
  });
});
