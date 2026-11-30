import { describe, expect, it } from 'bun:test';
import type {
  Profile,
  ProgrammeQuery,
  ProgrammeRow,
  ProgrammeSearchEvent,
  SearchInput,
  SourceAdapter,
  SourceId,
} from '../contracts';
import type { CoreDeps } from '../ports';
import type { HttpClient } from '../ports';
import { createSearchEngine } from './index';

const NOW = '2026-11-30T00:00:00.000Z';

function row(overrides: Partial<ProgrammeRow> & Pick<ProgrammeRow, 'source' | 'sourceKey' | 'countryCode'>): ProgrammeRow {
  return {
    sourceUrl: `https://example.org/${overrides.sourceKey}`,
    title: 'BSc Computer Science',
    university: { name: 'Example University' },
    fields: ['Computer Science'],
    fetchedAt: NOW,
    ...overrides,
  } as ProgrammeRow;
}

function fakeAdapter(
  id: SourceId,
  rows: (query: ProgrammeQuery) => ProgrammeRow[],
  calls: ProgrammeQuery[],
  credit = `Data from ${id}`,
): SourceAdapter {
  return {
    id,
    countries: 'all',
    credit,
    async list(query, _fetch, opts = {}) {
      calls.push(query);
      const list = rows(query);
      for (const item of list) opts.onRow?.(item);
      return { rows: list, total: list.length, truncated: false };
    },
  };
}

function profile(overrides: Partial<Profile> = {}): Profile {
  return {
    name: 'Ana',
    primaryLang: 'es',
    uiLang: 'en',
    languages: [{ lang: 'en', level: 'C1' }],
    program: 'IB',
    nationalities: ['CO'],
    ...overrides,
  };
}

function depsFor(current: Profile | null): CoreDeps {
  return {
    http: { fetch: async () => Promise.reject(new Error('no http in this test')) } as HttpClient,
    secrets: { get: async () => null },
    profile: { get: async () => current },
  };
}

const input = (overrides: Partial<SearchInput> = {}): SearchInput => ({
  careers: ['Computer Science'],
  scope: { kind: 'countries', codes: ['DE'] },
  filters: { tuitionFreeOnly: false, spokenLanguagesOnly: true, includeNeedToLearn: false },
  ...overrides,
});

async function run(
  current: Profile | null,
  scopeInput: SearchInput,
  route: (code: string) => SourceAdapter[],
): Promise<{ events: ProgrammeSearchEvent[]; calls: ProgrammeQuery[] }> {
  const events: ProgrammeSearchEvent[] = [];
  const calls: ProgrammeQuery[] = [];
  const engine = createSearchEngine({
    deps: depsFor(current),
    fetch: { http: async () => ({ status: 200, url: '', text: '' }), webview: async () => '' },
    route: (code) =>
      route(code).map((adapter) => ({
        ...adapter,
        async list(query, fetch, opts) {
          calls.push(query);
          return adapter.list(query, fetch, opts);
        },
      })),
  });
  await engine.search(scopeInput, (event) => events.push(event));
  return { events, calls };
}

describe('source-first search', () => {
  it('streams preview rows, then a ranked list and usage', async () => {
    const calls: ProgrammeQuery[] = [];
    const daad = fakeAdapter('daad', () => [row({ source: 'daad', sourceKey: 'd1', countryCode: 'DE' })], calls);
    const bp = fakeAdapter(
      'bachelorsportal',
      () => [row({ source: 'bachelorsportal', sourceKey: 'b1', countryCode: 'DE', title: 'BSc Data Science', fields: ['Data Science'] })],
      calls,
    );
    const { events, calls: seen } = await run(profile(), input(), () => [daad, bp]);

    const stages = events.filter((event) => event.type === 'stage');
    expect(stages).toEqual([
      { type: 'stage', stage: 'sources' },
      { type: 'stage', stage: 'ranking' },
    ]);
    const previews = events.filter((event) => event.type === 'rows');
    expect(previews.length).toBeGreaterThan(0);
    const ranked = events.find((event) => event.type === 'ranked');
    expect(ranked?.type).toBe('ranked');
    if (ranked?.type !== 'ranked') throw new Error('no ranked event');
    // Two distinct programmes (different keys), both kept.
    expect(ranked.rows).toHaveLength(2);
    const done = events.find((event) => event.type === 'done');
    if (done?.type !== 'done') throw new Error('no done event');
    expect(done.usage?.sources).toBe(2);
    expect(done.usage?.rows).toBe(2);
    expect(done.usage?.aiCalls).toBe(0); // no key: deterministic order, no error
    // Flags are always off to the sources: the student's filters are applied here.
    expect(seen.every((query) => query.freeOnly === false)).toBe(true);
    expect(seen.every((query) => query.languages === undefined)).toBe(true);
  });

  it('keeps the national register row and adds the portal link when both report a programme', async () => {
    const calls: ProgrammeQuery[] = [];
    const shared = { countryCode: 'DE', title: 'BSc Computer Science', university: { name: 'TU Berlin' } };
    const daad = fakeAdapter('daad', () => [row({ ...shared, source: 'daad', sourceKey: 'd1' })], calls);
    const bp = fakeAdapter('bachelorsportal', () => [row({ ...shared, source: 'bachelorsportal', sourceKey: 'b1' })], calls);
    const { events } = await run(profile(), input(), () => [daad, bp]);
    const ranked = events.find((event) => event.type === 'ranked');
    if (ranked?.type !== 'ranked') throw new Error('no ranked event');
    expect(ranked.rows).toHaveLength(1);
    expect(ranked.rows[0]!.row.source).toBe('daad');
    expect(ranked.rows[0]!.links).toEqual([{ source: 'bachelorsportal', url: 'https://example.org/b1' }]);
  });

  it('marks German public tuition free for a non-EU student from the country rules, not a label', async () => {
    const calls: ProgrammeQuery[] = [];
    const daad = fakeAdapter('daad', () => [row({ source: 'daad', sourceKey: 'd1', countryCode: 'DE' })], calls);
    const { events } = await run(profile(), input(), () => [daad]);
    const ranked = events.find((event) => event.type === 'ranked');
    if (ranked?.type !== 'ranked') throw new Error('no ranked event');
    expect(ranked.rows[0]!.free).toBe(true);
    expect(ranked.rows[0]!.feeStatus).toBe('international');
    expect(ranked.rows[0]!.fit.cost).toBe(1);
  });

  it('keeps unknown tuition in a normal search and marks it, but drops it when free-only', async () => {
    const calls: ProgrammeQuery[] = [];
    const bp = fakeAdapter('bachelorsportal', () => [row({ source: 'bachelorsportal', sourceKey: 'b1', countryCode: 'GB' })], calls);
    const unknown = await run({ ...profile(), nationalities: undefined }, input({ scope: { kind: 'countries', codes: ['GB'] } }), () => [bp]);
    const ranked = unknown.events.find((event) => event.type === 'ranked');
    if (ranked?.type !== 'ranked') throw new Error('no ranked event');
    expect(ranked.rows[0]!.free).toBeNull();

    const freeOnly = await run(
      { ...profile(), nationalities: undefined },
      input({ scope: { kind: 'countries', codes: ['GB'] }, filters: { tuitionFreeOnly: true, spokenLanguagesOnly: true, includeNeedToLearn: false } }),
      () => [bp],
    );
    const filtered = freeOnly.events.find((event) => event.type === 'ranked');
    if (filtered?.type !== 'ranked') throw new Error('no ranked event');
    expect(filtered.rows).toHaveLength(0);
  });

  it('filters rows taught only in a language the student does not speak', async () => {
    const calls: ProgrammeQuery[] = [];
    const german = row({ source: 'daad', sourceKey: 'd1', countryCode: 'DE', languages: ['de'] });
    const daad = fakeAdapter('daad', () => [german], calls);
    const { events } = await run(profile(), input(), () => [daad]);
    const ranked = events.find((event) => event.type === 'ranked');
    if (ranked?.type !== 'ranked') throw new Error('no ranked event');
    expect(ranked.rows).toHaveLength(0);

    const inclusive = await run(
      profile(),
      input({ filters: { tuitionFreeOnly: false, spokenLanguagesOnly: true, includeNeedToLearn: true } }),
      () => [daad],
    );
    const rows = inclusive.events.find((event) => event.type === 'ranked');
    if (rows?.type !== 'ranked') throw new Error('no ranked event');
    expect(rows.rows).toHaveLength(1);
  });

  it('widens once when nothing matched: drops degree keywords, then the whole continent', async () => {
    const calls: ProgrammeQuery[] = [];
    const daad = fakeAdapter(
      'daad',
      (query) => (query.degreeKeywords.length === 0 ? [row({ source: 'daad', sourceKey: 'd1', countryCode: 'DE' })] : []),
      calls,
    );
    const { events } = await run(profile(), input({ degreeKeywords: ['BSc'] }), () => [daad]);
    const ranked = events.find((event) => event.type === 'ranked');
    if (ranked?.type !== 'ranked') throw new Error('no ranked event');
    expect(ranked.rows).toHaveLength(1);
    // Two passes: the first with the degree keyword, the second without.
    expect(calls.some((query) => query.degreeKeywords.length > 0)).toBe(true);
    expect(calls.some((query) => query.degreeKeywords.length === 0)).toBe(true);
    expect(events.filter((event) => event.type === 'stage' && event.stage === 'sources')).toHaveLength(2);
  });

  it('widens to neighbouring countries when the chosen country has no rows at all', async () => {
    const calls: ProgrammeQuery[] = [];
    const bp = fakeAdapter(
      'bachelorsportal',
      (query) => (query.scope.kind === 'countries' && query.scope.codes.length === 1 && query.scope.codes[0] === 'DE'
        ? []
        : [row({ source: 'bachelorsportal', sourceKey: 'b1', countryCode: 'FR' })]),
      calls,
    );
    const { events } = await run(profile(), input(), () => [bp]);
    const ranked = events.find((event) => event.type === 'ranked');
    if (ranked?.type !== 'ranked') throw new Error('no ranked event');
    expect(ranked.rows[0]!.row.countryCode).toBe('FR');
    const scopes = calls.map((query) => (query.scope.kind === 'countries' ? query.scope.codes.join(',') : query.scope.kind));
    expect(scopes.some((scope) => scope.includes('FR'))).toBe(true);
  });

  it('reports a source error only when every source failed', async () => {
    const events: ProgrammeSearchEvent[] = [];
    const broken: SourceAdapter = {
      id: 'daad',
      countries: ['DE'],
      credit: 'DAAD',
      async list() {
        throw new Error('down');
      },
    };
    const engine = createSearchEngine({
      deps: depsFor(profile()),
      fetch: { http: async () => ({ status: 500, url: '', text: '' }), webview: async () => '' },
      route: () => [broken],
    });
    await engine.search(input(), (event) => events.push(event));
    expect(events.some((event) => event.type === 'error')).toBe(true);
  });
});
