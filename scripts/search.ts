/**
 * Run the source-first Finder without the UI.
 *
 *   bun run scripts/search.ts "Computer Science" DE
 *   bun run scripts/search.ts "Medicine" --continent Europe --free
 *   bun run scripts/search.ts "Law" GB --json
 *
 * Rows are real listing data from Bachelorsportal and the national registers; no AI key is
 * needed. With a key, one `rank` call refines the order and writes the explanations; without one,
 * the deterministic order is shown.
 */
import type {
  Continent,
  FetchPort,
  FetchResult,
  Level,
  Profile,
  Program,
  ProgrammeSearchEvent,
  RankedProgramme,
  SearchInput,
} from '../src/core/contracts';
import { FetchHttpClient } from '../src/core/adapters/fetchHttp';
import { EnvSecretStore, StaticProfile, StaticSettings, silentLogger } from '../src/core/adapters/env';
import { createSearchEngine } from '../src/core/search/index';

const CONTINENTS: Continent[] = [
  'Africa',
  'Asia',
  'Europe',
  'North America',
  'South America',
  'Oceania',
];

/** Plain global fetch, so the CLI needs no Tauri runtime. */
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
    throw new Error('The listing sources do not use the webview.');
  },
};

interface Args {
  careers: string[];
  countries: string[];
  continent: Continent | null;
  program: Program;
  level: Level;
  nationality: string | null;
  free: boolean;
  includeNeedToLearn: boolean;
  json: boolean;
}

function parseArgs(argv: string[]): Args {
  const positional: string[] = [];
  const args: Args = {
    careers: [],
    countries: [],
    continent: null,
    program: 'IB',
    level: 'C1',
    nationality: null,
    free: false,
    includeNeedToLearn: false,
    json: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg) continue;
    if (arg === '--continent') {
      const value = argv[++i] ?? '';
      const matched = CONTINENTS.find((c) => c.toLowerCase() === value.toLowerCase());
      if (!matched) throw new Error(`Unknown continent: ${value}`);
      args.continent = matched;
    } else if (arg === '--program') {
      args.program = (argv[++i] ?? 'IB').toUpperCase() as Program;
    } else if (arg === '--level') {
      args.level = (argv[++i] ?? 'C1') as Level;
    } else if (arg === '--nationality') {
      args.nationality = (argv[++i] ?? '').toUpperCase() || null;
    } else if (arg === '--free' || arg === '--tuition-free') {
      args.free = true;
    } else if (arg === '--include-need-to-learn') {
      args.includeNeedToLearn = true;
    } else if (arg === '--json') {
      args.json = true;
    } else if (arg.startsWith('--')) {
      throw new Error(`Unknown flag: ${arg}`);
    } else {
      positional.push(arg);
    }
  }
  const career = positional.shift();
  if (!career) {
    throw new Error(
      'Usage: bun run scripts/search.ts "<career>" [COUNTRY...] [--continent Europe] [--free]',
    );
  }
  args.careers = [career];
  args.countries = positional.map((code) => code.toUpperCase());
  return args;
}

function profileFor(args: Args): Profile {
  return {
    name: 'CLI student',
    primaryLang: 'en',
    uiLang: 'en',
    languages: [{ lang: 'en', level: args.level }],
    program: args.program,
    ...(args.nationality ? { nationalities: [args.nationality] } : {}),
    budget: args.free ? { freeOnly: true } : undefined,
  };
}

function line(entry: RankedProgramme, rank: number): string {
  const { row } = entry;
  const tuition = entry.free === true ? 'free' : row.tuition ? `${row.tuition.amount} ${row.tuition.currency}/${row.tuition.period}` : 'unknown';
  const fit = Math.round(entry.fit.overall * 100);
  return `${String(rank).padStart(3)}. [${fit}] ${row.university.name} — ${row.title} (${row.city ?? row.countryCode}) · ${tuition} · ${entry.whyFits}`;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const input: SearchInput = {
    careers: args.careers,
    scope: args.continent
      ? { kind: 'continent', continent: args.continent }
      : args.countries.length > 0
        ? { kind: 'countries', codes: args.countries }
        : { kind: 'global' },
    filters: {
      tuitionFreeOnly: args.free,
      spokenLanguagesOnly: true,
      includeNeedToLearn: args.includeNeedToLearn,
    },
  };
  const profile = profileFor(args);
  const engine = createSearchEngine({
    deps: {
      http: new FetchHttpClient(),
      secrets: new EnvSecretStore(),
      settings: new StaticSettings(),
      profile: new StaticProfile(profile),
      logger: silentLogger,
    },
    fetch: liveFetch,
  });

  let previewRows = 0;
  let previewAt: number | null = null;
  let ranked: RankedProgramme[] = [];
  const start = performance.now();
  const onEvent = (event: ProgrammeSearchEvent) => {
    if (event.type === 'rows') {
      previewRows = event.rows.length;
      previewAt ??= performance.now() - start;
    } else if (event.type === 'source') {
      console.log(`  source ${event.source}: ${event.total} matches${event.truncated ? ' (truncated)' : ''}`);
    } else if (event.type === 'ranked') {
      ranked = event.rows;
    } else if (event.type === 'done') {
      console.log(
        `\n${event.usage?.rows ?? ranked.length} rows · ${event.usage?.sources ?? 0} sources · ${event.usage?.aiCalls ?? 0} AI calls · ${event.usage?.ms ?? 0} ms`,
      );
    } else if (event.type === 'error') {
      console.error(`error: ${event.message}`);
    }
  };
  await engine.search(input, onEvent, {});
  console.log(
    `first preview: ${previewRows} rows${previewAt === null ? '' : ` at ${Math.round(previewAt)} ms`}`,
  );
  if (args.json) {
    console.log(JSON.stringify(ranked, null, 2));
    return;
  }
  ranked.forEach((entry, index) => console.log(line(entry, index + 1)));
}

await main();
