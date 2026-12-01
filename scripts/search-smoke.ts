/**
 * Live smoke test for the source-first Finder (plan W3.A). NOT part of `bun test`.
 *
 *   bun scripts/search-smoke.ts
 *   bun scripts/search-smoke.ts --json
 *
 * Six countries, one field each, with a test profile (Colombian, IB, English C1). For each it
 * reports the time to the first preview rows, the time to the ranked order, the row count, the
 * sources used, the AI calls and the estimated cost (cap for a search: $0.03).
 *
 * The `plan`/`rank` jobs run on CommandCode; the run reads no OpenRouter key, so no paid web
 * search can happen. CommandCode reports tokens, not dollars, so the cost is priced from the
 * listed CommandCode rates for the ranking model (`COMMANDCODE_PRICING`).
 */
import type {
  FetchPort,
  FetchResult,
  Profile,
  ProgrammeSearchEvent,
  Provider,
  RankedProgramme,
  SearchInput,
  SourceAdapter,
  SourceId,
} from '../src/core/contracts';
import { FetchHttpClient } from '../src/core/adapters/fetchHttp';
import type { CoreDeps, SecretStore } from '../src/core/ports';
import { COUNTRY_ROUTES } from '../src/core/sources/routing';
import { createBachelorsportalAdapter } from '../src/core/sources/bachelorsportal';
import { createCricosAdapter } from '../src/core/sources/cricos';
import { createDaadAdapter } from '../src/core/sources/daad';
import { createDiscoverUniAdapter } from '../src/core/sources/discoveruni';
import { createParcoursupAdapter } from '../src/core/sources/parcoursup';
import { createStudyinfoAdapter } from '../src/core/sources/studyinfo';
import { MemorySourceCache } from '../src/core/sources/cache';
import { createSearchEngine } from '../src/core/search/index';
import { readKeychainKey } from './eval/keys';
import { commandCodePricing, UsageMeter } from './eval/budget';
import { JOB_MODELS } from '../src/core/config';
import type { TokenUsage } from '../src/core/ai/types';

const COST_CAP_USD = 0.03;

/** `plan` and `rank` share the CommandCode JSON model; its listed rate prices the AI calls. */
const AI_PRICING = commandCodePricing([JOB_MODELS.rank.model])[JOB_MODELS.rank.model];

/**
 * The app paces every request per host in Rust (`src-tauri/src/net.rs`); a Bun script bypasses
 * that, so the same gaps live here. Without them this smoke would page Bachelorsportal five times
 * in half a second and report timings the real app can never reach.
 */
const PACING_MS: Record<string, number> = {
  'omnisearch.bachelorsportal.com': 1_000,
  'www.bachelorsportal.com': 2_000,
  'data.education.gouv.fr': 250,
  'data.gov.au': 250,
  'opintopolku.fi': 250,
  'www2.daad.de': 250,
  'search-api-v2-prod-hxhpghhdg3dqdhft.uksouth-01.azurewebsites.net': 250,
};
const lastStartByHost = new Map<string, number>();

async function waitForHost(url: string): Promise<void> {
  let host: string;
  try {
    host = new URL(url).host.toLowerCase();
  } catch {
    return;
  }
  const gap = PACING_MS[host] ?? 0;
  const last = lastStartByHost.get(host);
  if (gap > 0 && last !== undefined) {
    const wait = last + gap - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  }
  lastStartByHost.set(host, Date.now());
}

const liveFetch: FetchPort = {
  async http(url: string, init?: { method?: 'GET' | 'POST'; headers?: Record<string, string>; body?: string; signal?: AbortSignal }): Promise<FetchResult> {
    init?.signal?.throwIfAborted();
    await waitForHost(url);
    const response = await fetch(url, {
      method: init?.method ?? 'GET',
      headers: init?.headers,
      body: init?.body,
      signal: init?.signal ?? AbortSignal.timeout(60_000),
    });
    return { status: response.status, url: response.url || url, text: await response.text() };
  },
  async webview(): Promise<string> {
    throw new Error('The listing sources do not use the webview.');
  },
};

/**
 * CommandCode only. The Finder here is source-first and its `plan`/`rank` jobs run on CommandCode,
 * so this smoke never reads an OpenRouter key: the paid web search cannot run by accident (cost
 * rule) and a run that needed it would fail visibly instead of spending money.
 */
const secrets: SecretStore = {
  async get(provider: Provider): Promise<string | null> {
    if (provider !== 'commandcode') return null;
    const fromEnv = process.env.COMMANDCODE_API_KEY;
    if (fromEnv?.trim()) return fromEnv.trim();
    return readKeychainKey('commandcode') || null;
  },
};

function adapters(): Record<SourceId, SourceAdapter | undefined> {
  const cache = new MemorySourceCache();
  return {
    bachelorsportal: createBachelorsportalAdapter({ cache }),
    parcoursup: createParcoursupAdapter({ cache }),
    cricos: createCricosAdapter({ cache }),
    studyinfo: createStudyinfoAdapter({ cache }),
    daad: createDaadAdapter({ cache }),
    discoveruni: createDiscoverUniAdapter({ cache }),
    scorecard: undefined,
  };
}

const profile: Profile = {
  name: 'Smoke student',
  primaryLang: 'es',
  uiLang: 'en',
  languages: [{ lang: 'en', level: 'C1' }],
  program: 'IB',
  nationalities: ['CO'],
  residence: 'CO',
  residenceYears: 18,
  diploma: { kind: 'IB', country: 'CO', examYear: 2026 },
  grades: { ib: { predictedTotal: 36 } },
  intakeYear: 2027,
};

interface Query {
  name: string;
  input: SearchInput;
}

const baseFilters = { tuitionFreeOnly: false, spokenLanguagesOnly: true, includeNeedToLearn: false };

const QUERIES: Query[] = [
  {
    name: 'Computer Science / Germany',
    input: { careers: ['Computer Science'], scope: { kind: 'countries', codes: ['DE'] }, filters: baseFilters },
  },
  {
    name: 'Medicine / France',
    input: { careers: ['Medicine'], scope: { kind: 'countries', codes: ['FR'] }, filters: baseFilters },
  },
  {
    name: 'Law / UK',
    input: { careers: ['Law'], scope: { kind: 'countries', codes: ['GB'] }, filters: baseFilters },
  },
  {
    name: 'Nursing / Australia',
    input: { careers: ['Nursing'], scope: { kind: 'countries', codes: ['AU'] }, filters: baseFilters },
  },
  {
    name: 'Business / Netherlands',
    input: { careers: ['Business'], scope: { kind: 'countries', codes: ['NL'] }, filters: baseFilters },
  },
  {
    name: 'Psychology / US, free only',
    input: {
      careers: ['Psychology'],
      scope: { kind: 'countries', codes: ['US'] },
      filters: { ...baseFilters, tuitionFreeOnly: true },
    },
  },
];

interface Result {
  name: string;
  firstRowsMs: number | null;
  firstRankedMs: number | null;
  rankedMs: number | null;
  rows: number;
  sources: string[];
  aiCalls: number;
  promptTokens: number;
  completionTokens: number;
  costUsd: number;
  examples: string[];
  error: string | null;
}

async function runQuery(query: Query): Promise<Result> {
  const started = performance.now();
  let firstRowsMs: number | null = null;
  let firstRankedMs: number | null = null;
  let rankedMs: number | null = null;
  let sources: string[] = [];
  let ranked: RankedProgramme[] = [];
  let usage: { sources: number; rows: number; aiCalls: number; ms: number } | undefined;
  let error: string | null = null;
  /** One meter per query: CommandCode repeats a cumulative usage object in every chunk. */
  const meter = new UsageMeter();
  let providerCostUsd = 0;
  const table = adapters();

  const deps: CoreDeps = {
    http: new FetchHttpClient(),
    secrets,
    settings: { getModel: async () => null, getDefaultProvider: async () => null },
    profile: { get: async () => profile },
    logger: { warn: (message) => console.error(`  [warn] ${message}`) },
  };
  const engine = createSearchEngine({
    deps,
    fetch: liveFetch,
    route: (code) => (COUNTRY_ROUTES[code] ?? ['bachelorsportal']).map((id) => table[id]).filter((a): a is SourceAdapter => Boolean(a)),
    onAiUsage: (value: TokenUsage) => {
      meter.add(value);
      providerCostUsd += value.costUsd ?? 0;
    },
  });

  const onEvent = (event: ProgrammeSearchEvent) => {
    if (event.type === 'rows' && firstRowsMs === null && event.rows.length > 0) {
      firstRowsMs = performance.now() - started;
    } else if (event.type === 'source') {
      sources = [...sources.filter((source) => source !== event.source), event.source];
    } else if (event.type === 'ranked') {
      firstRankedMs ??= performance.now() - started;
      ranked = event.rows;
      rankedMs = performance.now() - started;
    } else if (event.type === 'done') {
      usage = event.usage;
    } else if (event.type === 'error') {
      error = event.message;
    }
  };

  await engine.search(query.input, onEvent, {});
  return {
    name: query.name,
    firstRowsMs: firstRowsMs === null ? null : Math.round(firstRowsMs),
    firstRankedMs: firstRankedMs === null ? null : Math.round(firstRankedMs),
    rankedMs: rankedMs === null ? null : Math.round(rankedMs),
    rows: usage?.rows ?? ranked.length,
    sources: sources.length > 0 ? sources : [],
    aiCalls: usage?.aiCalls ?? 0,
    promptTokens: meter.promptTokens,
    completionTokens: meter.completionTokens,
    // A gateway that reports no cost is priced from its tokens at the list price.
    costUsd: providerCostUsd > 0 ? providerCostUsd : meter.usd(AI_PRICING),
    examples: ranked.slice(0, 3).map(
      (entry) =>
        `${entry.row.university.name} — ${entry.row.title}\n      why: ${entry.whyFits}` +
        (entry.free === null ? ' [free unknown]' : entry.free ? ' [free]' : ''),
    ),
    error,
  };
}

async function main(): Promise<void> {
  const json = process.argv.includes('--json');
  const results: Result[] = [];
  for (const query of QUERIES) {
    console.error(`\n${query.name}`);
    const result = await runQuery(query);
    results.push(result);
    const ok = result.error === null && result.rows > 0;
    const withinCap = result.costUsd <= COST_CAP_USD;
    console.error(
      `  first rows ${result.firstRowsMs ?? '—'} ms · first ranked ${result.firstRankedMs ?? '—'} ms · ` +
        `final ranked ${result.rankedMs ?? '—'} ms · ` +
        `${result.rows} rows · ${result.sources.length} sources · ${result.aiCalls} AI calls · ` +
        `${result.promptTokens}+${result.completionTokens} tokens · ` +
        `$${result.costUsd.toFixed(5)}${withinCap ? '' : ' OVER CAP'}${ok ? '' : ' NO ROWS'}`,
    );
    if (result.error) console.error(`  error: ${result.error}`);
    for (const example of result.examples) console.error(`  · ${example}`);
  }

  const summary = {
    results,
    firstRowsP95: Math.round(
      results.map((r) => r.firstRowsMs ?? Infinity).sort((a, b) => a - b)[Math.max(0, results.length - 2)] ?? 0,
    ),
    firstRankedP95: Math.round(
      results.map((r) => r.firstRankedMs ?? Infinity).sort((a, b) => a - b)[Math.max(0, results.length - 2)] ?? 0,
    ),
    rankedP95: Math.round(
      results.map((r) => r.rankedMs ?? Infinity).sort((a, b) => a - b)[Math.max(0, results.length - 2)] ?? 0,
    ),
    totalCostUsd: Number(results.reduce((sum, r) => sum + r.costUsd, 0).toFixed(4)),
    allHaveRows: results.every((r) => r.rows > 0),
  };
  if (json) console.log(JSON.stringify(summary, null, 2));
  console.error(
    `\nfirst rows p95 ${summary.firstRowsP95} ms (target ≤ 1500) · ranked p95 ${summary.rankedP95} ms ` +
      `(target ≤ 4000) · total $${summary.totalCostUsd} · every query has rows: ${summary.allHaveRows ? 'yes' : 'NO'}`,
  );
}

if (import.meta.main) await main();
