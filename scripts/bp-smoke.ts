/**
 * Live Bachelorsportal smoke test (not part of `bun test`).
 *
 *   bun run scripts/bp-smoke.ts
 *
 * Germany + Computer Science through the real adapter and the real API. Reports the source total,
 * the first-20-rows latency, the 100-row latency, the cached repeat latency, and the API's facet
 * inventory. Exits non-zero when a speed gate is missed.
 */
import type { FetchPort, FetchResult, ProgrammeQuery } from '../src/core/contracts';
import {
  BP_MAX_ROWS,
  BP_SEARCH_URL,
  createBachelorsportalAdapter,
} from '../src/core/sources/bachelorsportal';
import { MemorySourceCache } from '../src/core/sources/cache';

const HOST_PACING_MS: Record<string, number> = {
  'omnisearch.bachelorsportal.com': 1_000,
  'www.bachelorsportal.com': 2_000,
};

class PacedFetch implements FetchPort {
  private readonly lastHit = new Map<string, number>();
  facets: Record<string, Record<string, number>> | undefined;
  totalReported: number | undefined;

  async http(
    url: string,
    init?: {
      method?: 'GET' | 'POST';
      headers?: Record<string, string>;
      body?: string;
      signal?: AbortSignal;
    },
  ): Promise<FetchResult> {
    const host = new URL(url).host;
    const gap = HOST_PACING_MS[host] ?? 0;
    const last = this.lastHit.get(host);
    if (last !== undefined) {
      const wait = gap - (Date.now() - last);
      if (wait > 0) await Bun.sleep(wait);
    }
    this.lastHit.set(host, Date.now());

    const response = await fetch(url, {
      method: init?.method ?? 'GET',
      headers: init?.headers,
      body: init?.body,
      signal: init?.signal,
    });
    const text = await response.text();
    if (url === BP_SEARCH_URL) {
      try {
        const payload = JSON.parse(text) as {
          filtersFacets?: Record<string, Record<string, number>>;
          totalResultsCount?: number;
        };
        this.facets = payload.filtersFacets ?? this.facets;
        this.totalReported = payload.totalResultsCount ?? this.totalReported;
      } catch {
        // The adapter reports invalid JSON; nothing to add here.
      }
    }
    return { status: response.status, url: response.url, text };
  }

  async webview(): Promise<string> {
    throw new Error('the smoke test does not open programme pages');
  }
}

function fmt(ms: number): string {
  return `${ms.toFixed(0)} ms`;
}

const query: ProgrammeQuery = {
  scope: { kind: 'countries', codes: ['DE'] },
  fieldOfStudy: ['Computer Science'],
  degreeKeywords: [],
  freeOnly: false,
};

const adapter = createBachelorsportalAdapter({
  cache: new MemorySourceCache(),
  now: () => Date.now(),
});

const live = new PacedFetch();
const started = performance.now();
let firstTwenty = 0;
let rowsSeen = 0;
const result = await adapter.list(query, live, {
  onRow: () => {
    rowsSeen += 1;
    if (rowsSeen === 20 && firstTwenty === 0) firstTwenty = performance.now() - started;
  },
});
const allRows = performance.now() - started;

const cachedFetch = new PacedFetch();
const cachedStart = performance.now();
const cached = await adapter.list(query, cachedFetch, {});
const cachedMs = performance.now() - cachedStart;
// A cache hit must not touch the network; `cachedFetch` would have paced/requests otherwise.
const cacheWentToNetwork = cachedFetch.facets !== undefined;

const facets = live.facets ?? {};
const facetInventory = Object.entries(facets)
  .map(([key, values]) => {
    const counts = Object.values(values);
    const sum = counts.reduce((a, b) => a + b, 0);
    return `${key}: ${Object.keys(values).length} values (${sum} rows)`;
  })
  .sort()
  .join('\n');

console.log('--- Bachelorsportal smoke: Germany + Computer Science ---');
console.log(`api total:        ${result.total}`);
console.log(`rows fetched:     ${result.rows.length} (cap ${BP_MAX_ROWS})`);
console.log(`truncated:        ${result.truncated}`);
console.log(`first 20 rows:    ${firstTwenty ? fmt(firstTwenty) : 'n/a'}`);
console.log(`all rows:         ${fmt(allRows)}`);
console.log(`cached repeat:    ${fmt(cachedMs)} (${cached.rows.length} rows, network=${cacheWentToNetwork})`);
console.log(`sample row:       ${result.rows[0]?.title} — ${result.rows[0]?.university.name} (${result.rows[0]?.countryCode})`);
console.log(`tuition sample:   ${result.rows[0]?.tuition?.amount} ${result.rows[0]?.tuition?.currency} (as shown: ${result.rows[0]?.tuition?.asShown})`);
console.log('\nAPI facets (key: value count, summed row counts):');
console.log(facetInventory || '(none captured)');

const failures: string[] = [];
if (firstTwenty === 0 || firstTwenty > 1_500) failures.push(`first 20 rows ${fmt(firstTwenty)} > 1500 ms`);
if (allRows > 7_000) failures.push(`all rows ${fmt(allRows)} > 7000 ms`);
if (cachedMs > 50) failures.push(`cached repeat ${fmt(cachedMs)} > 50 ms`);
if (cacheWentToNetwork) failures.push('cached repeat made a network request');
if (result.rows.length !== Math.min(result.total, BP_MAX_ROWS)) {
  failures.push(`expected ${Math.min(result.total, BP_MAX_ROWS)} rows, got ${result.rows.length}`);
}
if (cached.rows.length !== result.rows.length) failures.push('cache returned a different row count');

if (failures.length > 0) {
  console.error('\nFAILED:\n- ' + failures.join('\n- '));
  process.exit(1);
}
console.log('\nOK');
