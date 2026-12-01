/**
 * Finder eval (plan W4.2): the source-first pipeline over a recorded Bachelorsportal sample.
 *
 * Twenty countries (the 12 with CountryRules plus 8 more), one recorded listing page each. The
 * real BP adapter maps the payload, the real engine merges, filters and orders; the one AI rank
 * call is disabled because this process has no key, so ranking falls back to its deterministic
 * order and the eval can assert it twice. Nothing here touches the network: `FixtureFetch` only
 * answers requests whose country has a committed fixture.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  CountryRulesResult,
  FetchPort,
  Profile,
  ProgrammeRow,
  ProgrammeSearchEvent,
  RankedProgramme,
  SearchInput,
  SourceAdapter,
} from '../../src/core/contracts';
import type { CoreDeps, HttpClient } from '../../src/core/ports';
import { evaluateCountryRules } from '../../src/core/rules/index';
import { createSearchEngine, type SearchEngine } from '../../src/core/search/index';
import { feeInfoFor } from '../../src/core/search/fees';
import {
  BP_CREDIT,
  BP_SEARCH_URL,
  createBachelorsportalAdapter,
} from '../../src/core/sources/bachelorsportal';
import { MemorySourceCache } from '../../src/core/sources/cache';
import { stubRates } from '../../src/core/sources/testing';
import { SAMPLE_COUNTRIES, SAMPLE_FIELD } from './fixtures/bp/sample';

const FIXTURE_DIR = join(import.meta.dir, 'fixtures', 'bp');
const NOW = Date.parse('2026-11-30T00:00:00.000Z');
const COUNTRIES_WITH_RULES = 12;

const PROFILE: Profile = {
  name: 'Ana',
  primaryLang: 'es',
  uiLang: 'en',
  languages: [{ lang: 'en', level: 'C1' }],
  program: 'US',
  residence: 'CO',
  nationalities: ['CO'],
  diploma: { kind: 'NATIONAL', country: 'CO', name: 'Bachiller Académico' },
  intakeYear: 2027,
};

/** Answers the BP search with the recorded page for the country in the request body. */
class FixtureFetch implements FetchPort {
  readonly fixtures = new Map<string, string>();

  async load(): Promise<void> {
    for (const country of SAMPLE_COUNTRIES) {
      this.fixtures.set(country, await readFile(join(FIXTURE_DIR, `${country.toLowerCase()}-cs.json`), 'utf8'));
    }
  }

  async http(url: string, init?: { method?: 'GET' | 'POST'; body?: string }): Promise<{
    status: number;
    url: string;
    text: string;
  }> {
    assert.equal(url, BP_SEARCH_URL, 'the eval only answers Bachelorsportal search requests');
    const country = countryOf(init?.body);
    const text = this.fixtures.get(country);
    assert.ok(text, `no recorded Bachelorsportal page for ${country}`);
    return { status: 200, url, text };
  }

  async webview(): Promise<string> {
    throw new Error('the Finder eval never runs a webview script');
  }
}

function countryOf(body: string | undefined): string {
  assert.ok(body, 'the BP adapter must send a request body');
  const parsed = JSON.parse(body) as { filters?: Array<{ type: string; values: string[] }> };
  const scope = parsed.filters?.find((filter) => filter.type === 'ci');
  assert.equal(scope?.values.length, 1, 'each eval search names exactly one country');
  return scope.values[0]!.toUpperCase();
}

function deps(): CoreDeps {
  return {
    // Never used: the fixture fetch answers the adapter, and the AI rank call has no key.
    http: { fetch: async () => assert.fail('no plain HTTP is used in the eval') } as unknown as HttpClient,
    secrets: { get: async () => null },
    profile: { get: async () => PROFILE },
  };
}

function input(country: string, tuitionFreeOnly: boolean): SearchInput {
  return {
    careers: [SAMPLE_FIELD],
    fieldOfStudy: [SAMPLE_FIELD],
    scope: { kind: 'countries', codes: [country] },
    // Language filtering is covered by the unit tests; the eval asks every source for its rows.
    filters: { tuitionFreeOnly, spokenLanguagesOnly: false, includeNeedToLearn: false },
  };
}

interface SearchRun {
  ranked: RankedProgramme[];
  rows: number;
  aiCalls: number;
  credits: string[];
}

async function search(
  engine: SearchEngine,
  country: string,
  tuitionFreeOnly: boolean,
): Promise<SearchRun> {
  const events: ProgrammeSearchEvent[] = [];
  await engine.search(input(country, tuitionFreeOnly), (event) => events.push(event));
  const error = events.find((event) => event.type === 'error');
  if (error?.type === 'error') assert.fail(`${country}: ${error.message}`);
  const done = events.find((event) => event.type === 'done');
  assert.ok(done?.type === 'done', `${country}: the search never finished`);
  const ranked = events.flatMap((event) => (event.type === 'ranked' ? [event.rows] : [])).at(-1) ?? [];
  const credits = events.flatMap((event) => (event.type === 'source' ? [event.credit] : []));
  return { ranked, rows: ranked.length, aiCalls: done.usage?.aiCalls ?? 0, credits };
}

function expectedFree(row: ProgrammeRow, rules: CountryRulesResult | null): boolean | null {
  if (row.tuition) return row.tuition.amount === 0;
  const fallback = rules?.defaultFee.value ?? null;
  return fallback ? fallback.amount === 0 : null;
}

function keysOf(rows: RankedProgramme[]): string[] {
  return rows.map((entry) => `${entry.row.source}:${entry.row.sourceKey}`);
}

async function main(): Promise<void> {
  const started = Date.now();
  const fetchPort = new FixtureFetch();
  await fetchPort.load();

  const adapter = createBachelorsportalAdapter({
    cache: new MemorySourceCache(),
    rates: stubRates(),
    now: () => NOW,
  });
  const engine = createSearchEngine({ deps: deps(), fetch: fetchPort, route: () => [adapter] });

  assert.equal(SAMPLE_COUNTRIES.length, 20, 'the sample is 12 rule countries plus 8 more');
  const withRules = SAMPLE_COUNTRIES.filter((country) => evaluateCountryRules(country, PROFILE) !== null);
  assert.equal(withRules.length, COUNTRIES_WITH_RULES, 'the sample keeps the 12 CountryRules countries');

  let totalRows = 0;
  let freeRows = 0;
  for (const country of SAMPLE_COUNTRIES) {
    const rules = evaluateCountryRules(country, PROFILE);
    const expectedFeeStatus = rules?.feeStatus.value ?? null;

    const full = await search(engine, country, false);
    assert.ok(full.rows >= 1, `${country}: at least one row`);
    assert.equal(full.aiCalls, 0, `${country}: ranking never calls a model without a key`);
    assert.ok(full.credits.includes(BP_CREDIT), `${country}: the Bachelorsportal credit is present`);
    for (const entry of full.ranked) {
      const row = entry.row;
      assert.equal(row.source, 'bachelorsportal');
      assert.equal(row.countryCode, country);
      assert.ok(row.sourceKey && row.title && row.university.name, `${country}: a complete row`);
      assert.equal(row.fetchedAt, new Date(NOW).toISOString());
      assert.equal(entry.feeStatus, expectedFeeStatus, `${country}: fee status comes from CountryRules`);
      assert.equal(entry.free, expectedFree(row, rules), `${country}: free is the row's tuition or the rule default`);
      assert.ok(entry.whyFits.length > 0, `${country}: every row has a why-fits line`);
    }

    const freeOnly = await search(engine, country, true);
    const expectedFreeRows = full.ranked.filter((entry) => entry.free === true).length;
    assert.equal(freeOnly.rows, expectedFreeRows, `${country}: free-only drops exactly the priced rows`);
    for (const entry of freeOnly.ranked) {
      assert.equal(entry.free, true, `${country}: a free-only search never shows a priced programme`);
      assert.equal(entry.feeStatus, expectedFeeStatus);
    }

    totalRows += full.rows;
    freeRows += freeOnly.rows;
  }

  // Ranking is stubbed by the absent key: two runs of the same search give the same order.
  const first = await search(engine, 'DE', false);
  const second = await search(engine, 'DE', false);
  assert.deepEqual(keysOf(second.ranked), keysOf(first.ranked), 'the deterministic order is stable');

  // Merge/dedupe: a second register reporting the same programme keeps one row and links both.
  const at = await search(engine, 'AT', false);
  const duplicate = at.ranked[0]!;
  const fakeRegister: SourceAdapter = {
    id: 'daad',
    countries: 'all',
    credit: 'Test national register',
    async list() {
      return {
        rows: [
          {
            ...duplicate.row,
            source: 'daad' as const,
            sourceKey: 'ad-duplicate',
            sourceUrl: 'https://example.test/ad-duplicate',
          },
          {
            ...duplicate.row,
            source: 'daad' as const,
            sourceKey: 'ad-unique',
            sourceUrl: 'https://example.test/ad-unique',
            title: `${duplicate.row.title} (national register)`,
          },
        ],
        total: 2,
        truncated: false,
      };
    },
  };
  const mergeEngine = createSearchEngine({
    deps: deps(),
    fetch: fetchPort,
    route: (code) => (code === 'AT' ? [adapter, fakeRegister] : [adapter]),
  });
  const merged = await search(mergeEngine, 'AT', false);
  assert.equal(merged.rows, at.rows + 1, 'the duplicate is merged, the new programme is kept');
  const mergedDuplicate = merged.ranked.find((entry) => entry.row.sourceKey === duplicate.row.sourceKey);
  assert.ok(mergedDuplicate, 'the portal row is the one kept');
  assert.deepEqual(mergedDuplicate.links.map((link) => link.url), ['https://example.test/ad-duplicate']);
  assert.ok(merged.credits.includes('Test national register'), 'the second credit is shown');

  const elapsed = Date.now() - started;
  console.log(
    `finder eval: ${SAMPLE_COUNTRIES.length} countries ` +
      `(${withRules.length} with CountryRules), ${totalRows} rows, ${freeRows} free-only rows, ` +
      `merge/dedupe ok, ${elapsed} ms`,
  );
}

await main();
