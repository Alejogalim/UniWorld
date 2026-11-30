/**
 * Live smoke test for the national source adapters (plan W2.B2).
 *
 * NOT part of `bun test` — it hits the real APIs. Run it with:
 *   bun scripts/national-smoke.ts
 *   bun scripts/national-smoke.ts "Data Science"      # other field-of-study phrase
 *   bun scripts/national-smoke.ts "Computer Science" AU FI
 *
 * One query per source ("Computer Science" by default). For each source it reports the source's
 * own total, how many rows came back, whether the result was truncated, the time to the first
 * streamed row, the time to the full list, and the time for an immediate second call served from
 * the 7-day cache (which must make no network request).
 *
 * Bachelorsportal is included as the reference the national registers are compared against.
 */
import type {
  FetchPort,
  FetchResult,
  ProgrammeQuery,
  ProgrammeRow,
  SourceAdapter,
} from '../src/core/contracts';
import { createBachelorsportalAdapter } from '../src/core/sources/bachelorsportal';
import { MemorySourceCache } from '../src/core/sources/cache';
import { createCricosAdapter } from '../src/core/sources/cricos';
import { createDaadAdapter } from '../src/core/sources/daad';
import { createDiscoverUniAdapter } from '../src/core/sources/discoveruni';
import { createParcoursupAdapter } from '../src/core/sources/parcoursup';
import { createStudyinfoAdapter } from '../src/core/sources/studyinfo';

/** Plain global fetch, so the smoke script needs no Tauri runtime. */
const liveFetch: FetchPort = {
  async http(url: string, init?: { method?: 'GET' | 'POST'; headers?: Record<string, string>; body?: string; signal?: AbortSignal }): Promise<FetchResult> {
    const response = await fetch(url, {
      method: init?.method ?? 'GET',
      headers: init?.headers,
      body: init?.body,
      signal: init?.signal ?? AbortSignal.timeout(60_000),
    });
    return { status: response.status, url: response.url || url, text: await response.text() };
  },
  async webview(): Promise<string> {
    throw new Error('the national sources do not use the webview');
  },
};

interface Measurement {
  id: string;
  credit: string;
  total: number;
  rows: number;
  truncated: boolean;
  firstMs: number | null;
  allMs: number;
  cachedMs: number;
  cachedRows: number;
}

const COUNTRIES: Record<string, string> = {
  parcoursup: 'FR',
  cricos: 'AU',
  studyinfo: 'FI',
  daad: 'DE',
  discoveruni: 'GB',
  bachelorsportal: 'FR',
};

function makeAdapters(): SourceAdapter[] {
  return [
    createParcoursupAdapter({ cache: new MemorySourceCache() }),
    createCricosAdapter({ cache: new MemorySourceCache() }),
    createStudyinfoAdapter({ cache: new MemorySourceCache() }),
    createDaadAdapter({ cache: new MemorySourceCache() }),
    createDiscoverUniAdapter({ cache: new MemorySourceCache() }),
    createBachelorsportalAdapter({ cache: new MemorySourceCache() }),
  ];
}

function queryFor(id: string, field: string): ProgrammeQuery {
  return {
    scope: { kind: 'countries', codes: [COUNTRIES[id] ?? 'FR'] },
    fieldOfStudy: [field],
    degreeKeywords: [],
    freeOnly: false,
  };
}

async function measure(adapter: SourceAdapter, field: string): Promise<Measurement> {
  const query = queryFor(adapter.id, field);
  let firstMs: number | null = null;
  const start = performance.now();
  const result = await adapter.list(query, liveFetch, {
    onRow: () => {
      if (firstMs === null) firstMs = performance.now() - start;
    },
  });
  const allMs = performance.now() - start;

  const cachedStart = performance.now();
  const cached = await adapter.list(query, liveFetch);
  const cachedMs = performance.now() - cachedStart;

  return {
    id: adapter.id,
    credit: adapter.credit,
    total: result.total,
    rows: result.rows.length,
    truncated: result.truncated,
    firstMs: firstMs === null ? null : Math.round(firstMs),
    allMs: Math.round(allMs),
    cachedMs: Math.round(cachedMs),
    cachedRows: cached.rows.length,
  };
}

function pad(value: string | number, width: number): string {
  return String(value).padStart(width);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const field = args[0] ?? 'Computer Science';
  const only = args.slice(1).map((id) => id.toLowerCase());
  const adapters = makeAdapters().filter((adapter) => only.length === 0 || only.includes(adapter.id));

  console.log(`\nNational sources smoke — field "${field}"\n`);
  console.log(
    `${'source'.padEnd(16)}${pad('total', 7)}${pad('rows', 6)}${pad('trunc', 7)}${pad('first', 7)}${pad('all', 7)}${pad('cached', 8)}`,
  );

  const failures: string[] = [];
  for (const adapter of adapters) {
    try {
      const m = await measure(adapter, field);
      console.log(
        `${m.id.padEnd(16)}${pad(m.total, 7)}${pad(m.rows, 6)}${pad(m.truncated ? 'yes' : 'no', 7)}` +
          `${pad(m.firstMs === null ? '-' : `${m.firstMs}ms`, 7)}${pad(`${m.allMs}ms`, 7)}` +
          `${pad(`${m.cachedMs}ms`, 8)}`,
      );
      if (m.cachedRows !== m.rows) {
        failures.push(`${m.id}: cache returned ${m.cachedRows} rows, live returned ${m.rows}`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.log(`${adapter.id.padEnd(16)} FAILED — ${message}`);
      failures.push(`${adapter.id}: ${message}`);
    }
  }

  console.log('\ncredits (shown next to each source in the UI):');
  for (const adapter of adapters) console.log(`  ${adapter.id.padEnd(16)} ${adapter.credit}`);

  if (failures.length > 0) {
    console.log('\nfailures:');
    for (const failure of failures) console.log(`  ${failure}`);
    process.exitCode = 1;
  }
}

await main();
