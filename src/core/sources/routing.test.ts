import { describe, expect, it } from 'bun:test';
import type { ProgrammeQuery, ProgrammeRow, SourceId } from '../contracts';
import type { SecretStore } from '../ports';
import { COUNTRY_ROUTES, mergeListings, programmeKey, sourcesFor } from './routing';
import { scorecard as scriptScorecard } from './scorecard';
import { StubFetch, jsonResult } from './testing';

function row(
  source: SourceId,
  sourceKey: string,
  title: string,
  university: string,
  sourceUrl = `https://example.test/${source}/${sourceKey}`,
  countryCode = 'FR',
): ProgrammeRow {
  return {
    source,
    sourceKey,
    sourceUrl,
    title,
    university: { name: university },
    countryCode,
    fields: [],
    fetchedAt: '2026-11-30T00:00:00.000Z',
  };
}

describe('country routing', () => {
  it('puts the national register first where it beats the portal', () => {
    expect(sourcesFor('FR').map((adapter) => adapter.id)).toEqual(['parcoursup', 'bachelorsportal']);
    expect(sourcesFor('AU').map((adapter) => adapter.id)).toEqual(['cricos', 'bachelorsportal']);
    expect(sourcesFor('FI').map((adapter) => adapter.id)).toEqual(['studyinfo', 'bachelorsportal']);
    expect(sourcesFor('DE').map((adapter) => adapter.id)).toEqual(['daad', 'bachelorsportal']);
    expect(sourcesFor('US').map((adapter) => adapter.id)).toEqual(['scorecard', 'bachelorsportal']);
  });

  it('puts Bachelorsportal first in the UK and Discover Uni as verification', () => {
    expect(sourcesFor('GB').map((adapter) => adapter.id)).toEqual(['bachelorsportal', 'discoveruni']);
  });

  it('falls back to Bachelorsportal everywhere else', () => {
    expect(sourcesFor('NL').map((adapter) => adapter.id)).toEqual(['bachelorsportal']);
    expect(sourcesFor('JP').map((adapter) => adapter.id)).toEqual(['bachelorsportal']);
  });

  it('normalises the country code', () => {
    expect(sourcesFor(' fr ').map((adapter) => adapter.id)).toEqual(['parcoursup', 'bachelorsportal']);
  });

  it('routes the five national registers plus the portal only', () => {
    expect(Object.keys(COUNTRY_ROUTES).sort()).toEqual(['AU', 'DE', 'FI', 'FR', 'GB', 'US']);
  });
});

describe('scorecard key wiring', () => {
  const usQuery: ProgrammeQuery = {
    scope: { kind: 'countries', codes: ['US'] },
    fieldOfStudy: ['Nursing'],
    degreeKeywords: [],
    freeOnly: false,
  };

  function secretsWith(account: string | null, fail = false): SecretStore {
    return {
      async get() {
        return null;
      },
      async getAccount(name) {
        if (fail) throw new Error('keychain locked');
        return name === 'scorecard' ? account : null;
      },
    };
  }

  function emptyPayload() {
    return jsonResult({ metadata: { total: 0 }, results: [] });
  }

  it('asks the keychain account the Settings field writes', async () => {
    const [scorecard] = sourcesFor('US', { secrets: secretsWith('keychain-key') });
    const fetch = new StubFetch(emptyPayload);
    await scorecard!.list(usQuery, fetch);
    expect(fetch.calls[0]?.url).toContain('api_key=keychain-key');
  });

  it('falls back to the environment when the account is empty or the keychain refuses', async () => {
    const before = process.env.SCORECARD_API_KEY;
    process.env.SCORECARD_API_KEY = 'env-key';
    try {
      for (const secrets of [secretsWith(null), secretsWith(null, true)]) {
        const [scorecard] = sourcesFor('US', { secrets });
        const fetch = new StubFetch(emptyPayload);
        await scorecard!.list(usQuery, fetch);
        expect(fetch.calls[0]?.url).toContain('api_key=env-key');
      }
    } finally {
      if (before === undefined) delete process.env.SCORECARD_API_KEY;
      else process.env.SCORECARD_API_KEY = before;
    }
  });

  it('keeps the missing-key reason when neither the keychain nor the environment has one', async () => {
    const before = { scorecard: process.env.SCORECARD_API_KEY, dataGov: process.env.DATA_GOV_API_KEY };
    delete process.env.SCORECARD_API_KEY;
    delete process.env.DATA_GOV_API_KEY;
    try {
      const [scorecard] = sourcesFor('US', { secrets: secretsWith(null) });
      await expect(scorecard!.list(usQuery, new StubFetch(emptyPayload))).rejects.toThrow(
        /Settings → Data sources/,
      );
    } finally {
      if (before.scorecard === undefined) delete process.env.SCORECARD_API_KEY;
      else process.env.SCORECARD_API_KEY = before.scorecard;
      if (before.dataGov === undefined) delete process.env.DATA_GOV_API_KEY;
      else process.env.DATA_GOV_API_KEY = before.dataGov;
    }
  });

  it('leaves the script route on the environment loader', () => {
    // No keychain offered → the shared adapter, whose key loader is `scorecardKeyFromEnv`.
    expect(sourcesFor('US')[0]).toBe(scriptScorecard);
  });
});

describe('merging listings', () => {
  const national = row('parcoursup', '51670', 'Licence Informatique', 'Université de Nantes');
  const portal = row(
    'bachelorsportal',
    '491799',
    'licence informatique',
    'UNIVERSITÉ DE NANTES',
    'https://www.bachelorsportal.com/studies/491799/licence-informatique.html',
  );
  const otherNational = row('parcoursup', '51671', 'Licence Mathématiques', 'Université de Nantes');

  it('keys a programme on country, institution and title', () => {
    expect(programmeKey(national)).toBe(programmeKey(portal));
    expect(programmeKey(national)).not.toBe(programmeKey(otherNational));
  });

  it('keeps the national row and the portal URL as an extra link', () => {
    const merged = mergeListings([
      { source: 'parcoursup', rows: [national, otherNational], total: 538, truncated: true },
      { source: 'bachelorsportal', rows: [portal], total: 389, truncated: false },
    ]);

    expect(merged.rows.length).toBe(2);
    const first = merged.rows[0];
    expect(first.row.source).toBe('parcoursup');
    expect(first.row.sourceKey).toBe('51670');
    expect(first.sources).toEqual(['parcoursup', 'bachelorsportal']);
    expect(first.links).toEqual([
      {
        source: 'bachelorsportal',
        url: 'https://www.bachelorsportal.com/studies/491799/licence-informatique.html',
      },
    ]);
    expect(merged.rows[1].sources).toEqual(['parcoursup']);
    expect(merged.rows[1].links).toEqual([]);
  });

  it('does not duplicate a URL a source already carries', () => {
    const merged = mergeListings([
      { source: 'parcoursup', rows: [national] },
      { source: 'bachelorsportal', rows: [{ ...portal, sourceUrl: national.sourceUrl }] },
    ]);
    expect(merged.rows.length).toBe(1);
    expect(merged.rows[0].links).toEqual([]);
    expect(merged.rows[0].sources).toEqual(['parcoursup', 'bachelorsportal']);
  });

  it('reports per-source totals and any truncation', () => {
    const merged = mergeListings([
      { source: 'parcoursup', rows: [national], total: 538, truncated: true },
      { source: 'bachelorsportal', rows: [otherNational], total: 389, truncated: false },
    ]);
    expect(merged.total).toBe(927);
    expect(merged.truncated).toBe(true);
    expect(merged.perSource).toEqual([
      { source: 'parcoursup', total: 538, truncated: true },
      { source: 'bachelorsportal', total: 389, truncated: false },
    ]);
  });

  it('keeps the College Scorecard row for a U.S. programme and the portal URL as a link', () => {
    const register = row(
      'scorecard',
      '100654:1101',
      'Computer Science',
      'Auburn University',
      'https://collegescorecard.ed.gov/school/?100654',
      'US',
    );
    const portal = row(
      'bachelorsportal',
      '491799',
      'computer science',
      'AUBURN UNIVERSITY',
      'https://www.bachelorsportal.com/studies/491799/computer-science.html',
      'US',
    );
    const merged = mergeListings([
      { source: 'scorecard', rows: [register], total: 1, truncated: true },
      { source: 'bachelorsportal', rows: [portal], total: 1, truncated: false },
    ]);
    expect(merged.rows.length).toBe(1);
    expect(merged.rows[0].row.source).toBe('scorecard');
    expect(merged.rows[0].sources).toEqual(['scorecard', 'bachelorsportal']);
    expect(merged.rows[0].links).toEqual([
      {
        source: 'bachelorsportal',
        url: 'https://www.bachelorsportal.com/studies/491799/computer-science.html',
      },
    ]);
  });

  it('is empty for no lists', () => {
    expect(mergeListings([])).toEqual({ rows: [], total: 0, truncated: false, perSource: [] });
  });
});
