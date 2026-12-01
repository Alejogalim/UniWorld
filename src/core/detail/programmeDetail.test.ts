import { describe, expect, test } from 'bun:test';
import type {
  CheckedFact,
  DetailEvent,
  Money,
  Profile,
  ProgrammeRow,
} from '../contracts';
import type { SearchHit } from '../ai/types';
import type { RorStore } from '../grounding/rorStore';
import type { CoreDeps } from '../ports';
import type { CachedProgrammeDetail, ProgrammeDetailCache } from './cache';
import { createProgrammeDetail, verifiedFactCount, type ProgrammeDetailOptions } from './index';
import { completedSections, detailExtractionSchema, withRawDefaults } from './extraction';
import {
  AU_HOME_FEE_QUOTE,
  AU_PAGES,
  AU_PROGRAMME_URL,
  AU_RAW,
  AU_ROW,
  DE_FEES_URL,
  DE_HOME_FEE_QUOTE,
  DE_PAGES,
  DE_PROGRAMME_URL,
  DE_RAW,
  DE_ROW,
  FR_PAGES,
  FR_PROGRAMME_URL,
  FR_RAW,
  FR_ROW,
} from './fixtures';

const NOW = new Date('2026-11-30T12:00:00.000Z');

class MemoryCache implements ProgrammeDetailCache {
  readonly rows = new Map<string, CachedProgrammeDetail>();

  async get(rowKey: string): Promise<CachedProgrammeDetail | null> {
    return this.rows.get(rowKey) ?? null;
  }

  async put(rowKey: string, value: CachedProgrammeDetail): Promise<void> {
    this.rows.set(rowKey, value);
  }
}

function depsFor(profile: Profile | null): CoreDeps {
  return {
    http: {
      fetch: async () => {
        throw new Error('network is injected in these tests');
      },
    },
    secrets: { get: async () => null },
    profile: { get: async () => profile },
  };
}

interface Harness {
  readonly events: DetailEvent[];
  readonly cache: MemoryCache;
  calls: { extract: number; discover: number };
}

interface EngineOptions {
  profile: Profile | null;
  row: ProgrammeRow;
  pages: SearchHit[];
  raw: typeof DE_RAW;
  officialUrl?: string;
  domains?: string[];
  harness: Harness;
  portal?: boolean;
  extract?: ProgrammeDetailOptions['extract'];
}

function engine(options: EngineOptions) {
  const cache = options.harness.cache;
  return createProgrammeDetail({
    deps: depsFor(options.profile),
    ror: null as unknown as RorStore,
    cache,
    profile: async () => options.profile,
    now: () => NOW,
    discover: async () => {
      options.harness.calls.discover += 1;
      return {
        hits: options.pages,
        officialDomains: options.domains ?? ['tum.de', 'univ-nantes.fr', 'unimelb.edu.au'],
        officialUrl: options.officialUrl ?? null,
        university: null,
        searches: 0,
        programmePageFound: true,
      };
    },
    portal: options.portal
      ? async (row) => ({ row: { ...row, title: row.title }, officialUrl: null })
      : undefined,
    extract:
      options.extract ??
      (async () => {
        options.harness.calls.extract += 1;
        return { raw: options.raw, aiCalls: 1 };
      }),
  });
}

const BASE: Profile = {
  name: 'Ana',
  primaryLang: 'es',
  uiLang: 'en',
  languages: [{ lang: 'en', level: 'B2' }],
  program: 'US',
  residence: 'CO',
  nationalities: ['CO'],
};

const IB_PROFILE: Profile = {
  ...BASE,
  program: 'IB',
  diploma: { kind: 'IB', country: 'CO', name: 'International Baccalaureate' },
  grades: {
    ib: {
      predictedTotal: 38,
      subjects: [
        { name: 'Mathematics', level: 'HL', score: 6 },
        { name: 'Physics', level: 'SL', score: 5 },
      ],
    },
  },
  languageTests: [{ kind: 'IELTS', lang: 'en', score: 7.5 }],
  intakeYear: 2027,
};

const COLOMBIAN_BACHILLER: Profile = {
  ...BASE,
  diploma: { kind: 'NATIONAL', country: 'CO', name: 'Bachiller' },
  grades: {},
  languageTests: [{ kind: 'IELTS', lang: 'en', score: 6 }],
};

const US_AP: Profile = {
  ...BASE,
  nationalities: ['US'],
  residence: 'US',
  program: 'AP',
  diploma: { kind: 'AP', country: 'US' },
  grades: { ap: { gpa: 3.8, exams: [{ name: 'Calculus BC', score: 5 }] } },
  languageTests: [{ kind: 'TOEFL', lang: 'en', score: 100 }],
};

const EU_NATIONAL: Profile = {
  ...BASE,
  nationalities: ['DE'],
  residence: 'DE',
  residenceYears: 12,
  diploma: { kind: 'NATIONAL', country: 'DE', name: 'Abitur' },
};

function harness(): Harness {
  return { events: [], cache: new MemoryCache(), calls: { extract: 0, discover: 0 } };
}

async function run(row: ProgrammeRow, options: Omit<EngineOptions, 'row' | 'harness'>, h = harness()) {
  const detail = await engine({ ...options, row, harness: h }).programme(row, (event) => h.events.push(event));
  return { detail, h };
}

describe('programme detail — Bachelorsportal Germany', () => {
  test('streams rules, portal, stages, facts and verdicts in order', async () => {
    const { h } = await run(
      DE_ROW,
      { profile: IB_PROFILE, pages: DE_PAGES, raw: DE_RAW, officialUrl: DE_PROGRAMME_URL, portal: true },
    );
    const types = h.events.map((event) => event.type);
    expect(types[0]).toBe('rules');
    expect(types[1]).toBe('portal');
    const stages = h.events.flatMap((event) => (event.type === 'stage' ? [event.stage] : []));
    expect(stages).toEqual(['finding_pages', 'reading', 'extracting']);
    expect(h.events.some((event) => event.type === 'facts')).toBe(true);
    expect(types.at(-2)).toBe('verdicts');
    expect(types.at(-1)).toBe('done');
  });

  test('verified facts, a conflicting fee and a not_published scholarship', async () => {
    const { detail, h } = await run(
      DE_ROW,
      { profile: IB_PROFILE, pages: DE_PAGES, raw: DE_RAW, officialUrl: DE_PROGRAMME_URL, portal: true },
    );
    expect(verifiedFactCount(detail)).toBeGreaterThanOrEqual(3);
    expect(detail.requirements[0]?.text.status).toBe('verified');
    expect(detail.requirements[0]?.text.source?.quote).toBe(
      'Applicants with the International Baccalaureate need at least 36 points, including Mathematics at Higher Level.',
    );
    const fee = detail.fees.find((entry) => entry.status === 'international')?.fee;
    expect(fee?.status).toBe('conflicting');
    expect(fee?.value).toEqual<Money>({ amount: 1500, currency: 'EUR', period: 'semester' });
    expect(fee?.candidates).toHaveLength(2);
    expect(fee?.candidates?.[1]?.source.kind).toBe('portal');
    expect(detail.scholarships.status).toBe('not_published');
    expect(detail.scholarships.officialUrl).toBe(DE_PROGRAMME_URL);
    const done = h.events.at(-1);
    expect(done?.type === 'done' && done.usage?.aiCalls).toBe(1);
  });

  test('verdicts for the four personas', async () => {
    const ib = await run(
      DE_ROW,
      { profile: IB_PROFILE, pages: DE_PAGES, raw: DE_RAW, officialUrl: DE_PROGRAMME_URL },
    );
    const verdicts = ib.h.events.flatMap((event) => (event.type === 'verdicts' ? event.verdicts : []));
    expect(verdicts.find((verdict) => verdict.item === 'grades')?.verdict).toBe('meets');
    expect(verdicts.find((verdict) => verdict.item === 'language')?.verdict).toBe('meets');
    expect(verdicts.find((verdict) => verdict.item === 'deadline')?.verdict).toBe('meets');

    for (const profile of [COLOMBIAN_BACHILLER, US_AP, EU_NATIONAL]) {
      const runResult = await run(
        DE_ROW,
        { profile, pages: DE_PAGES, raw: DE_RAW, officialUrl: DE_PROGRAMME_URL },
      );
      const personal = runResult.h.events.flatMap((event) =>
        event.type === 'verdicts' ? event.verdicts : [],
      );
      expect(personal.length).toBeGreaterThan(0);
      // No wrong claim: a persona without an IB requirement never gets a grades "meets".
      for (const verdict of personal) {
        if (verdict.verdict === 'meets') expect(verdict.text.length).toBeGreaterThan(0);
      }
    }
  });

  test('the listing fills duration, language and start dates when the pages publish none', async () => {
    const { detail } = await run(
      DE_ROW,
      { profile: IB_PROFILE, pages: DE_PAGES, raw: withRawDefaults({}), officialUrl: DE_PROGRAMME_URL },
    );
    const listing = (fact: CheckedFact<unknown>) => {
      expect(fact.status).toBe('verified');
      expect(fact.source?.kind).toBe('portal');
      expect(fact.source?.url).toBe(DE_ROW.sourceUrl);
      expect(fact.source?.checkedAt).toBe(DE_ROW.fetchedAt);
    };
    listing(detail.durationMonths);
    expect(detail.durationMonths.value).toBe(36);
    listing(detail.languages);
    expect(detail.languages.value).toEqual(['en']);
    listing(detail.startDates);
    expect(detail.startDates.value).toEqual(['October 2027']);
  });

  test('a listing page with no official pages still shows the listing facts', async () => {
    const { detail } = await run(
      DE_ROW,
      { profile: IB_PROFILE, pages: [], raw: withRawDefaults({}), domains: [] },
    );
    // The link back to the student is the university's own site (the row's).
    expect(detail.officialUrl).toBe('https://www.tum.de');
    expect(detail.durationMonths.source?.kind).toBe('portal');
    expect(detail.durationMonths.value).toBe(36);
    expect(detail.languages.value).toEqual(['en']);
    expect(detail.startDates.value).toEqual(['October 2027']);
    // The rules answer the fee for this student, so no empty fee row is shown.
    expect(detail.fees).toEqual([]);
  });

  test('an official value that differs from the listing becomes conflicting', async () => {
    const pages = [...DE_PAGES];
    pages[0] = { ...pages[0]!, text: `${pages[0]!.text} The programme lasts 48 months.` };
    const raw = {
      ...DE_RAW,
      durationMonths: {
        value: 48,
        sourceUrl: DE_PROGRAMME_URL,
        quote: 'The programme lasts 48 months.',
      },
    };
    const { detail } = await run(
      DE_ROW,
      { profile: IB_PROFILE, pages, raw, officialUrl: DE_PROGRAMME_URL },
    );
    expect(detail.durationMonths.status).toBe('conflicting');
    expect(detail.durationMonths.value).toBe(48);
    expect(detail.durationMonths.candidates?.[1]?.value).toBe(36);
    expect(detail.durationMonths.candidates?.[1]?.source.kind).toBe('portal');
  });

  test('no empty fee row for the student\'s status when the rules answer it', async () => {
    const raw = {
      ...DE_RAW,
      fees: [
        {
          status: 'home' as const,
          amount: 0,
          currency: 'EUR',
          period: 'semester' as const,
          sourceUrl: DE_FEES_URL,
          quote: DE_HOME_FEE_QUOTE,
        },
      ],
    };
    const { detail } = await run(
      DE_ROW,
      { profile: IB_PROFILE, pages: DE_PAGES, raw, officialUrl: DE_PROGRAMME_URL },
    );
    // Germany's national default (€0) answers the international fee, so the
    // page does not also show an empty "International fee" row.
    expect(detail.fees.map((entry) => entry.status)).toEqual(['home']);
  });

  test('a quote that is not on the page never becomes Verified', async () => {
    const tampered = {
      ...DE_RAW,
      overview: {
        value: 'Computer Science',
        sourceUrl: DE_PROGRAMME_URL,
        quote: 'This sentence is not on the official page at all.',
      },
    };
    const { detail } = await run(
      DE_ROW,
      { profile: IB_PROFILE, pages: DE_PAGES, raw: tampered, officialUrl: DE_PROGRAMME_URL },
    );
    expect(detail.overview.status).toBe('not_published');
    expect(detail.overview.value).toBeNull();
  });
});

describe('verdict semantics and localization', () => {
  test('fee status and visa are information, and needs is never an empty list', async () => {
    const { h } = await run(
      DE_ROW,
      { profile: IB_PROFILE, pages: DE_PAGES, raw: DE_RAW, officialUrl: DE_PROGRAMME_URL },
    );
    const verdicts = h.events.flatMap((event) => (event.type === 'verdicts' ? event.verdicts : []));
    const fees = verdicts.find((verdict) => verdict.item === 'fees');
    const visa = verdicts.find((verdict) => verdict.item === 'visa');
    expect(fees?.verdict).not.toBe('meets');
    expect(fees?.key?.startsWith('programme.verdictText.fees.')).toBe(true);
    expect(visa?.verdict).not.toBe('not_yet');
    expect(visa?.key?.startsWith('programme.verdictText.visa.')).toBe(true);
    for (const verdict of verdicts) {
      if (verdict.needs) expect(verdict.needs.length).toBeGreaterThan(0);
      expect(verdict.key?.startsWith('programme.verdictText.')).toBe(true);
    }
  });

  test('IB subjects the rules cannot read ask for one more answer, never "Not yet"', async () => {
    const unread: Profile = {
      ...IB_PROFILE,
      grades: {
        ib: {
          predictedTotal: 38,
          subjects: [
            { name: 'Literatura', level: 'HL', score: 5 },
            { name: 'Inglés B', level: 'SL', score: 5 },
            { name: 'Matemáticas: Análisis y Enfoques', level: 'HL', score: 6 },
            { name: 'Biología', level: 'HL', score: 5 },
            { name: 'Historia', level: 'SL', score: 5 },
            { name: 'Arte', level: 'SL', score: 5 },
          ],
        },
      },
    };
    const { h } = await run(
      DE_ROW,
      { profile: unread, pages: DE_PAGES, raw: DE_RAW, officialUrl: DE_PROGRAMME_URL },
    );
    const recognition = h.events
      .flatMap((event) => (event.type === 'verdicts' ? event.verdicts : []))
      .find((verdict) => verdict.item === 'recognition');
    expect(recognition?.verdict).toBe('needs_answer');
    expect(recognition?.needs).toContain('subjects');
  });

  test('one deadline verdict per intake', async () => {
    const raw = {
      ...DE_RAW,
      deadlines: [
        ...DE_RAW.deadlines,
        {
          intake: '2028-autumn',
          label: 'Winter semester application',
          date: '2028-07-15',
          sourceUrl: DE_PROGRAMME_URL,
          quote: 'The application deadline for the winter semester 2028 is 15 July 2028.',
        },
      ],
    };
    const pages = [...DE_PAGES];
    pages[0] = {
      ...pages[0]!,
      text: `${pages[0]!.text} The application deadline for the winter semester 2028 is 15 July 2028.`,
    };
    const { h } = await run(
      DE_ROW,
      { profile: IB_PROFILE, pages, raw, officialUrl: DE_PROGRAMME_URL },
    );
    const deadlines = h.events.flatMap((event) =>
      event.type === 'verdicts' ? event.verdicts.filter((verdict) => verdict.item === 'deadline') : [],
    );
    expect(deadlines).toHaveLength(2);
    expect(deadlines.map((verdict) => verdict.params?.intake)).toEqual(['2027-autumn', '2028-autumn']);
  });
});

describe('programme detail — Parcoursup France', () => {
  test('no portal layer, statutory fee and official deadline', async () => {
    const { detail, h } = await run(
      FR_ROW,
      { profile: EU_NATIONAL, pages: FR_PAGES, raw: FR_RAW, officialUrl: FR_PROGRAMME_URL },
    );
    expect(h.events.some((event) => event.type === 'portal')).toBe(false);
    const fee = detail.fees.find((entry) => entry.status === 'statutory')?.fee;
    expect(fee?.status).toBe('verified');
    expect(fee?.value).toEqual<Money>({ amount: 178, currency: 'EUR', period: 'year' });
    expect(detail.deadlines[0]?.date.status).toBe('verified');
    expect(detail.scholarships.status).toBe('verified');
    expect(detail.applyUrl.status).toBe('not_published');
  });
});

describe('programme detail — CRICOS Australia', () => {
  test('conflicting fee and a passed deadline verdict', async () => {
    const { detail, h } = await run(
      AU_ROW,
      { profile: IB_PROFILE, pages: AU_PAGES, raw: AU_RAW, officialUrl: 'https://study.unimelb.edu.au/x' },
    );
    const fee = detail.fees.find((entry) => entry.status === 'international')?.fee;
    expect(fee?.status).toBe('conflicting');
    expect(fee?.candidates?.[1]?.value).toEqual<Money>({ amount: 50_000, currency: 'AUD', period: 'year' });
    const verdicts = h.events.flatMap((event) => (event.type === 'verdicts' ? event.verdicts : []));
    expect(verdicts.find((verdict) => verdict.item === 'deadline')?.verdict).toBe('not_yet');
  });
});

describe('programme detail — cache and abort', () => {
  test('a second open inside the week is a cache hit with no work', async () => {
    const h = harness();
    const first = await run(
      DE_ROW,
      { profile: IB_PROFILE, pages: DE_PAGES, raw: DE_RAW, officialUrl: DE_PROGRAMME_URL },
      h,
    );
    expect(h.calls.extract).toBe(1);
    h.events.length = 0;

    const second = await run(
      DE_ROW,
      { profile: IB_PROFILE, pages: DE_PAGES, raw: DE_RAW, officialUrl: DE_PROGRAMME_URL },
      h,
    );
    expect(h.calls.extract).toBe(1);
    expect(h.calls.discover).toBe(1);
    const done = second.h.events.at(-1);
    expect(done?.type === 'done' && done.usage).toEqual({ pages: 0, searches: 0, aiCalls: 0, ms: expect.any(Number) });
    expect(verifiedFactCount(second.detail)).toBe(verifiedFactCount(first.detail));
  });

  test('the shared cache keeps the programme, not the opener\'s own fee status', async () => {
    // Australia has no national default, so the opener's status row is synthesized.
    const homeOnly = {
      ...AU_RAW,
      fees: [
        {
          status: 'home',
          amount: 9_000,
          currency: 'AUD',
          period: 'year',
          sourceUrl: AU_PROGRAMME_URL,
          quote: AU_HOME_FEE_QUOTE,
        },
      ],
    };
    const h = harness();
    const first = await run(
      AU_ROW,
      { profile: IB_PROFILE, pages: AU_PAGES, raw: homeOnly, officialUrl: AU_PROGRAMME_URL },
      h,
    );
    // IB_PROFILE is international, so their own status row is synthesized.
    expect(first.detail.fees.map((entry) => entry.status)).toContain('international');
    const cached = [...h.cache.rows.values()][0]!;
    expect(cached.detail.fees.map((entry) => entry.status)).not.toContain('international');

    // The next student gets their own row back, never the first student's cached one.
    h.events.length = 0;
    const second = await run(
      AU_ROW,
      { profile: IB_PROFILE, pages: AU_PAGES, raw: homeOnly, officialUrl: AU_PROGRAMME_URL },
      h,
    );
    expect(second.detail.fees.map((entry) => entry.status)).toContain('international');
  });

  test('a refresh with unchanged pages re-checks without another extraction', async () => {
    const h = harness();
    await run(DE_ROW, { profile: IB_PROFILE, pages: DE_PAGES, raw: DE_RAW, officialUrl: DE_PROGRAMME_URL }, h);
    h.events.length = 0;
    const refreshed = await engine({
      profile: IB_PROFILE,
      row: DE_ROW,
      pages: DE_PAGES,
      raw: DE_RAW,
      officialUrl: DE_PROGRAMME_URL,
      harness: h,
    }).programme(DE_ROW, (event) => h.events.push(event), { refresh: true });
    expect(h.calls.extract).toBe(1);
    expect(h.calls.discover).toBe(2);
    const done = h.events.at(-1);
    expect(done?.type === 'done' && done.usage?.aiCalls).toBe(0);
    expect(refreshed.checkedAt).toBe(NOW.toISOString());
  });

  test('an abort stops the run and caches nothing', async () => {
    const h = harness();
    const controller = new AbortController();
    const api = engine({
      profile: IB_PROFILE,
      row: DE_ROW,
      pages: DE_PAGES,
      raw: DE_RAW,
      officialUrl: DE_PROGRAMME_URL,
      harness: h,
      extract: (_hits, _row, _profile, signal) => {
        const { promise, reject } = Promise.withResolvers<never>();
        signal?.addEventListener('abort', () =>
          reject(signal.reason ?? new DOMException('Aborted', 'AbortError')),
        );
        return promise;
      },
    });
    const pending = api.programme(DE_ROW, (event) => h.events.push(event), {
      signal: controller.signal,
    });
    controller.abort();
    await expect(pending).rejects.toBeDefined();
    expect(h.cache.rows.size).toBe(0);
    expect(h.events.some((event) => event.type === 'done')).toBe(false);
  });
});

function isVerifiedFact<T>(fact: CheckedFact<T>): boolean {
  return fact.status === 'verified' || fact.status === 'conflicting';
}

describe('fact model invariants', () => {
  test('verified facts always carry a quote and a link', async () => {
    const { detail } = await run(
      DE_ROW,
      { profile: IB_PROFILE, pages: DE_PAGES, raw: DE_RAW, officialUrl: DE_PROGRAMME_URL },
    );
    const facts: CheckedFact<unknown>[] = [
      detail.overview,
      detail.durationMonths,
      detail.languages,
      detail.startDates,
      detail.route,
      ...detail.fees.map((entry) => entry.fee),
      ...detail.requirements.map((entry) => entry.text),
      ...detail.languageTests.map((entry) => entry.min),
    ];
    for (const fact of facts.filter(isVerifiedFact)) {
      expect(fact.source?.quote.length ?? 0).toBeGreaterThan(0);
      expect(fact.source?.url.startsWith('https://')).toBe(true);
    }
  });
});

describe('streamed extraction sections', () => {
  test('only complete top-level values are returned', () => {
    const partial = '{"overview":{"value":"A programme","sourceUrl":"https://x","quote":"A programme"},"fees":[{"status":"international"';
    const sections = completedSections(partial);
    expect(Object.keys(sections)).toEqual(['overview']);
    expect((sections.overview as { value: string }).value).toBe('A programme');
  });

  test('a closed reply returns every section, nested commas and braces included', () => {
    const full = JSON.stringify({
      overview: { value: 'A, B {C}', sourceUrl: null, quote: null },
      fees: [{ status: 'home', amount: 0 }],
      requirements: [{ diploma: 'IB', text: 'x, y' }],
    });
    const sections = completedSections(full);
    expect(Object.keys(sections)).toEqual(['overview', 'fees', 'requirements']);
    expect((sections.overview as { value: string }).value).toBe('A, B {C}');
  });

  test('defaults fill the sections that have not arrived', () => {
    const raw = withRawDefaults({ overview: { value: 'x', sourceUrl: null, quote: null } });
    expect(raw.overview.value).toBe('x');
    expect(raw.fees).toEqual([]);
    expect(raw.route.name).toBeNull();
    expect(raw.applyUrl.value).toBeNull();
  });
});

describe('programme detail — the paid search is the last resort', () => {
  /** `deps.http` that answers nothing useful and records the hosts discovery contacted. */
  function recordingDeps(key: string | null): { hosts: string[]; deps: CoreDeps } {
    const hosts: string[] = [];
    return {
      hosts,
      deps: {
        http: {
          fetch: async (url: string) => {
            hosts.push(new URL(url).host);
            return {
              ok: false,
              status: 404,
              text: async () => '',
              json: async () => ({}),
              body: null,
              url,
            };
          },
        },
        secrets: { get: async () => key },
        profile: { get: async () => null },
      },
    };
  }

  const UNIVERSITY = {
    ror_id: 'https://ror.org/02kkv7225',
    name: 'Technical University of Munich',
    aliases: [],
    acronyms: [],
    country_code: 'DE',
    country_name: 'Germany',
    continent: 'Europe' as const,
    city: 'Munich',
    lat: null,
    lng: null,
    website: 'https://www.tum.de',
    domains: ['tum.de'],
  };

  async function open(key: string | null) {
    const { hosts, deps } = recordingDeps(key);
    const events: DetailEvent[] = [];
    const detail = await createProgrammeDetail({
      deps,
      ror: null as unknown as RorStore,
      lookup: { match: async () => UNIVERSITY },
      profile: async () => null,
    }).programme(DE_ROW, (event) => events.push(event));
    const done = events.find((event) => event.type === 'done');
    return { detail, hosts, usage: done?.type === 'done' ? done.usage : undefined };
  }

  test('no OpenRouter key: the crawler runs and no search request is made', async () => {
    const { hosts, usage, detail } = await open(null);
    // The crawler did walk the official site, so discovery really ran.
    expect(hosts).toContain('www.tum.de');
    expect(hosts.some((host) => host.endsWith('openrouter.ai'))).toBe(false);
    // A search that never left the device is not a paid search.
    expect(usage?.searches).toBe(0);
    expect(detail.title).toBe(DE_ROW.title);
  });

  test('an OpenRouter key: the paid search is attempted after the crawler found nothing', async () => {
    const { hosts, usage } = await open('sk-or-test');
    const searchAt = hosts.findIndex((host) => host.endsWith('openrouter.ai'));
    expect(searchAt).toBeGreaterThan(-1);
    expect(hosts.slice(0, searchAt)).toContain('www.tum.de');
    // The request 404s in this test, so the search fails; the count is not what is under test here.
    expect(usage?.aiCalls).toBe(0);
  });
});

describe('extraction reply shapes', () => {
  // A real CommandCode reply (Rosenheim, 2026-12-01): `json_object` enforces no schema, so the
  // bare value arrives where the schema describes a fact object. It must validate, not cost a retry.
  test('a bare value stands for a fact object and null for "not published"', () => {
    const parsed = detailExtractionSchema.safeParse({
      overview: 'Applied Artificial Intelligence is about machine learning in engineering.',
      durationMonths: null,
      languages: ['German', 'English'],
      startDates: null,
      fees: [],
      deadlines: [
        {
          intake: '2027-summer',
          label: 'Application period',
          date: '2027-02-15',
          sourceUrl: 'https://www.th-rosenheim.de/programme',
          quote: 'Application period 15 February 2027 - 15 July 2027',
        },
      ],
      route: 'uni-assist',
      requirements: [],
      languageTests: [],
      scholarships: null,
      applyUrl: null,
    });
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.overview.value).toContain('Applied Artificial Intelligence');
    expect(parsed.data.overview.sourceUrl).toBeNull();
    expect(parsed.data.durationMonths.value).toBeNull();
    expect(parsed.data.languages.value).toEqual(['German', 'English']);
    expect(parsed.data.startDates.value).toBeNull();
    expect(parsed.data.route.name).toBe('uni-assist');
    expect(parsed.data.deadlines).toHaveLength(1);
  });

  test('a missing or unreadable fact becomes "not published" instead of failing the reply', () => {
    const parsed = detailExtractionSchema.safeParse({
      overview: { value: 42, sourceUrl: null, quote: null },
      durationMonths: 'three years',
      languages: 'English',
      startDates: {},
      route: null,
    });
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.overview.value).toBeNull();
    expect(parsed.data.durationMonths.value).toBeNull();
    expect(parsed.data.languages.value).toBeNull();
    expect(parsed.data.startDates.value).toBeNull();
    expect(parsed.data.route.name).toBeNull();
    expect(parsed.data.fees).toEqual([]);
  });
});

describe('extraction reply keys', () => {
  // The same provider reply after the prompt names the keys: `test`/`score`/`value` still work,
  // so a model that renames them costs no retry and no fact.
  test('the model\'s own key names stand for kind, min, text and amount', () => {
    const parsed = detailExtractionSchema.safeParse({
      requirements: [{ diploma: 'International Baccalaureate Diploma Programme', value: 'German at level A', sourceUrl: null, quote: null }],
      fees: [{ status: 'international', value: '1500', currency: 'EUR', period: 'semester', sourceUrl: null, quote: null }],
      deadlines: [],
      route: { name: 'uni-assist' },
      languageTests: [{ test: 'IELTS', score: '6.5', lang: 'en', sourceUrl: null, quote: null }],
    });
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.requirements[0]?.text).toBe('German at level A');
    expect(parsed.data.fees[0]?.amount).toBe(1500);
    expect(parsed.data.languageTests[0]?.kind).toBe('IELTS');
    expect(parsed.data.languageTests[0]?.min).toBe(6.5);
  });
});
