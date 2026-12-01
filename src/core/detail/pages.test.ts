import { describe, expect, test } from 'bun:test';
import type { ProgrammeRow } from '../contracts';
import type { UniversityRecord } from '../grounding/types';
import type { CoreDeps, HttpResponseLike, HttpRequestInit } from '../ports';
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

function depsWith(
  fetch: (url: string, init?: HttpRequestInit) => Promise<HttpResponseLike>,
): CoreDeps {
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

describe('listing-provided programme links', () => {
  const DAAD_ROW: ProgrammeRow = {
    source: 'daad',
    sourceKey: '6217',
    sourceUrl: 'https://www2.daad.de/deutschland/studienangebote/international-programmes/en/detail/6217/',
    title: 'Advertising and Brand Design',
    university: { name: 'SRH University' },
    countryCode: 'DE',
    city: 'Berlin',
    fields: ['Design'],
    languages: ['en'],
    startDates: ['Winter semester'],
    fetchedAt: '2026-11-30T10:00:00.000Z',
  };
  const PROGRAMME_URL = 'https://www.srh-university.de/en/plp/ba-advertising/c/v/';
  // The two contact-block links of a DAAD detail page.
  const DAAD_HTML = `<html><body>
    <p class="mb-0 c-contact__location c-contact__location--title">
      <a class="c-contact__link" href="https://www.srh-university.de/en/">SRH University</a>
    </p>
    <dd class="d-block d-inline-block mb-2 mb-md-0 pb-md-0 c-contact__url">
      <a href="${PROGRAMME_URL}" target="_blank" rel="noopener">website</a>
    </dd>
  </body></html>`;
  const COURSE_HTML = `<html><body><h1>Advertising and Brand Design</h1><p>${'The programme is taught in English. '.repeat(
    20,
  )}</p></body></html>`;

  test('the DAAD detail page names the university site and the course page, no search', async () => {
    const requested: string[] = [];
    let searches = 0;
    const discovery = await discoverPages(DAAD_ROW, {
      deps: depsWith(async (url) => {
        requested.push(url);
        if (url === DAAD_ROW.sourceUrl) return response(DAAD_HTML);
        if (url === PROGRAMME_URL) return response(COURSE_HTML);
        return { ok: false, status: 404, text: async () => '', json: async () => ({}) };
      }),
      // The registry knows nothing about this private HEI.
      lookup: { match: async () => null },
      search: async () => {
        searches += 1;
        return [];
      },
      maxPages: 5,
    });
    expect(discovery.officialDomains).toEqual(['srh-university.de']);
    expect(discovery.hits[0]?.url).toBe(PROGRAMME_URL);
    expect(discovery.officialUrl).toBe(PROGRAMME_URL);
    expect(discovery.programmePageFound).toBe(true);
    expect(discovery.searches).toBe(0);
    expect(searches).toBe(0);
    expect(requested).toContain(DAAD_ROW.sourceUrl);
  });

  test('the DAAD listing is read without a browser user agent, which its WAF refuses', async () => {
    const agents: (string | undefined)[] = [];
    const discovery = await discoverPages(DAAD_ROW, {
      deps: depsWith(async (url, init) => {
        const agent = init?.headers?.['User-Agent'];
        agents.push(agent);
        if (url === DAAD_ROW.sourceUrl) {
          // Measured 2026-12-01: the browser string gets 403 on DAAD's own programme pages, the
          // app's own user agent gets the page. A 403 here costs the open its official link.
          return /Mozilla/.test(agent ?? '')
            ? { ok: false, status: 403, text: async () => '', json: async () => ({}) }
            : response(DAAD_HTML);
        }
        if (url === PROGRAMME_URL) return response(COURSE_HTML);
        return { ok: false, status: 404, text: async () => '', json: async () => ({}) };
      }),
      lookup: { match: async () => null },
      maxPages: 5,
    });
    expect(agents[0]).toBeUndefined();
    expect(discovery.officialDomains).toEqual(['srh-university.de']);
    expect(discovery.officialUrl).toBe(PROGRAMME_URL);
    expect(discovery.hits[0]?.url).toBe(PROGRAMME_URL);
  });

  test('a listing page with no contact links leaves discovery without a search', async () => {
    let searches = 0;
    const discovery = await discoverPages(DAAD_ROW, {
      deps: depsWith(async () => response('<html><body>No links here.</body></html>')),
      lookup: { match: async () => null },
      search: async () => {
        searches += 1;
        return [];
      },
      maxPages: 5,
    });
    expect(discovery.hits).toEqual([]);
    expect(discovery.officialUrl).toBeNull();
    expect(searches).toBe(0);
  });
});
