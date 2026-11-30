import { describe, expect, test } from 'bun:test';
import type { ProgrammeRow } from '../contracts';
import type { UniversityRecord } from '../grounding/types';
import type { CoreDeps, HttpResponseLike } from '../ports';
import { discoverPages, officialDomainsFor } from './pages';

const ROW: ProgrammeRow = {
  source: 'bachelorsportal',
  sourceKey: '42',
  sourceUrl: 'https://www.bachelorsportal.com/studies/42/x.html',
  title: 'Computer Science',
  university: { name: 'Example University', website: 'https://www.example.edu' },
  countryCode: 'NL',
  fields: ['Computer Science'],
  fetchedAt: '2026-11-30T10:00:00.000Z',
};

const RECORD: UniversityRecord = {
  ror_id: 'https://ror.org/000000001',
  name: 'Example University',
  aliases: [],
  acronyms: [],
  country_code: 'NL',
  country_name: 'Netherlands',
  continent: 'Europe',
  city: 'Amsterdam',
  lat: null,
  lng: null,
  website: 'https://www.example.edu',
  domains: ['example.edu'],
};

const SEARCH_HIT = {
  url: 'https://www.example.edu/programmes/computer-science',
  title: 'Computer Science — Example University',
  text: 'Highlight from the search provider: non-EU students pay a tuition fee of 1,500 EUR per semester.',
};

function response(html: string): HttpResponseLike {
  return { ok: true, status: 200, text: async () => html, json: async () => ({}) };
}

function depsWith(fetch: (url: string) => Promise<HttpResponseLike>): CoreDeps {
  return {
    http: { fetch },
    secrets: { get: async () => null },
    profile: { get: async () => null },
  };
}

const OFFLINE = async (): Promise<HttpResponseLike> => {
  throw new Error('offline');
};

describe('official page discovery', () => {
  test('official domains are the university registrable domain only', () => {
    expect(officialDomainsFor(RECORD, ROW)).toEqual(['example.edu']);
    // A ROR record that lists other institutions in the city adds none of them.
    const noisy: UniversityRecord = { ...RECORD, domains: ['example.edu', 'other-university.nl'] };
    expect(officialDomainsFor(noisy, ROW)).toEqual(['example.edu']);
  });

  test('a search result is only used when its page could be fetched', async () => {
    const discovery = await discoverPages(ROW, {
      deps: depsWith(OFFLINE),
      lookup: { match: async () => RECORD },
      fetchPages: async () => [],
      search: async () => [SEARCH_HIT],
      maxPages: 5,
    });
    expect(discovery.searches).toBe(1);
    // The provider highlight is not page text we fetched, so it never becomes evidence.
    expect(discovery.hits).toEqual([]);
  });

  test('a fetched search result carries the page text, not the highlight', async () => {
    const page = `<html><body><h1>Computer Science</h1><p>${'The programme is taught in English. '.repeat(
      20,
    )}</p></body></html>`;
    const discovery = await discoverPages(ROW, {
      deps: depsWith(async () => response(page)),
      lookup: { match: async () => RECORD },
      fetchPages: async () => [],
      search: async () => [SEARCH_HIT],
      maxPages: 5,
    });
    expect(discovery.hits).toHaveLength(1);
    expect(discovery.hits[0]?.text).toContain('The programme is taught in English.');
    expect(discovery.hits[0]?.text).not.toContain('Highlight from the search provider');
  });

  test('a third-party page never enters the official set', async () => {
    const discovery = await discoverPages(ROW, {
      deps: depsWith(async () => response(`<html><body>${'Third party text. '.repeat(30)}</body></html>`)),
      lookup: { match: async () => RECORD },
      fetchPages: async () => [],
      search: async () => [{ ...SEARCH_HIT, url: 'https://www.studyineurope.example/tum' }],
      maxPages: 5,
    });
    expect(discovery.hits).toEqual([]);
    expect(discovery.officialDomains).toEqual(['example.edu']);
  });
});
