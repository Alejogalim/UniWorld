/**
 * Measures the registry the way the app uses it.
 *
 * - Old path: parse the 11 MB JSON build input and build the same indexes in
 *   memory (what the UI thread used to do on startup / first search).
 * - New path: open data/registry.sqlite once, then run the exact port queries
 *   `RorStore.match` issues for 200 representative candidates, with per-query
 *   latency, then the worst cases (country fallback, mega token pool).
 *
 * Usage: bun run scripts/bench-registry.ts [--candidates 200]
 */
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { createRegistryFromRecords, openBunRegistry } from '../src/core/adapters/bunRegistry';
import { nameTokens } from '../src/core/normalize';
import type { CandidateIdentity, UniversityRecord } from '../src/core/grounding/types';
import type { RegistryCandidate, RegistryNameEntry, RegistryPort } from '../src/core/ports';
import { RorStore } from '../src/core/grounding/rorStore';

const DATA_DIR = path.resolve(import.meta.dir, '..', 'data');
const DB_PATH = path.join(DATA_DIR, 'registry.sqlite');
const JSON_PATH = path.join(DATA_DIR, 'universities.json');

const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

function percentile(samples: number[], fraction: number): number {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))] ?? 0;
}

function line(label: string, samples: number[]): string {
  return (
    `${label.padEnd(16)} p50 ${percentile(samples, 0.5).toFixed(3)} ms  ` +
    `p95 ${percentile(samples, 0.95).toFixed(3)} ms  max ${Math.max(...samples).toFixed(2)} ms  ` +
    `(n=${samples.length})`
  );
}

/** Time every port call so the reported numbers are the queries, not the scoring. */
class TimedPort implements RegistryPort {
  readonly calls = new Map<string, number[]>();

  constructor(private readonly inner: RegistryPort) {}

  // bun:sqlite answers synchronously, so the call itself is the measured work
  // (an async driver such as Tauri's IPC would need to time settlement instead).
  private record<T>(method: string, run: () => Promise<T>): Promise<T> {
    const started = performance.now();
    const result = run();
    const samples = this.calls.get(method) ?? [];
    samples.push(performance.now() - started);
    this.calls.set(method, samples);
    return result;
  }

  size(): Promise<number> {
    return this.record('size', () => this.inner.size());
  }

  byRorId(rorId: string): Promise<UniversityRecord | null> {
    return this.record('byRorId', () => this.inner.byRorId(rorId));
  }

  nameEntries(key: string): Promise<RegistryNameEntry[]> {
    return this.record('nameEntries', () => this.inner.nameEntries(key));
  }

  fullNameEntries(key: string): Promise<RegistryNameEntry[]> {
    return this.record('fullNameEntries', () => this.inner.fullNameEntries(key));
  }

  domainRecords(candidates: string[]): Promise<RegistryCandidate[]> {
    return this.record('domainRecords', () => this.inner.domainRecords(candidates));
  }

  tokenRecords(tokens: string[]): Promise<RegistryCandidate[]> {
    return this.record('tokenRecords', () => this.inner.tokenRecords(tokens));
  }

  countryRecords(countryCode: string): Promise<RegistryCandidate[]> {
    return this.record('countryRecords', () => this.inner.countryRecords(countryCode));
  }
}

/**
 * Realistic candidates: AI suggestions and extracted pages give real names,
 * aliases, acronyms and domains, plus the occasional near miss.
 */
function identitiesFor(records: UniversityRecord[], count: number): CandidateIdentity[] {
  const out: CandidateIdentity[] = [];
  for (let index = 0; index < count; index++) {
    const record = records[(index * 7919) % records.length]!;
    switch (index % 5) {
      case 0:
        out.push({ name: record.name, country: record.country_code });
        break;
      case 1:
        out.push({ name: record.aliases[0] ?? record.name });
        break;
      case 2:
        out.push({
          name: 'Some unrelated page title',
          sourceUrls: record.domains[0] ? [`https://www.${record.domains[0]}/study`] : [],
        });
        break;
      case 3:
        out.push({ name: record.acronyms[0] ?? record.name, country: record.country_code });
        break;
      default:
        // A near miss: the name with a typo, which exercises the fuzzy pool.
        out.push({ name: `${record.name.slice(0, Math.max(4, record.name.length - 3))}x` });
    }
  }
  return out;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const count = Number(argv.indexOf('--candidates') >= 0 ? argv[argv.indexOf('--candidates') + 1] : 200) || 200;

  // --- old path (what the UI thread used to do)
  const jsonStarted = performance.now();
  const raw: unknown = JSON.parse(readFileSync(JSON_PATH, 'utf8'));
  const jsonMs = performance.now() - jsonStarted;
  const records = (Array.isArray(raw) ? raw : []) as UniversityRecord[];
  const indexStarted = performance.now();
  createRegistryFromRecords(records);
  const indexMs = performance.now() - indexStarted;

  // --- new path: first query includes opening the file.
  const firstStarted = performance.now();
  const inner = openBunRegistry(DB_PATH);
  const timed = new TimedPort(inner);
  const store = new RorStore(timed);
  const identities = identitiesFor(records, count);
  const firstMatch = await store.match(identities[0]!);
  const firstQueryMs = performance.now() - firstStarted;
  const size = await inner.size();

  const before = process.memoryUsage();
  const matchSamples: number[] = [];
  let matched = 0;
  for (const identity of identities) {
    const started = performance.now();
    const match = await store.match(identity);
    matchSamples.push(performance.now() - started);
    if (match) matched++;
  }
  Bun.gc(true);
  const after = process.memoryUsage();
  const heapGrowth = (after.heapUsed - before.heapUsed) / 1024 / 1024;

  console.log(`registry: ${size} records, ${mb(statSync(DB_PATH).size)} on disk`);
  console.log(
    `old path: JSON.parse ${jsonMs.toFixed(0)} ms + in-memory index ${indexMs.toFixed(0)} ms ` +
      `= ${(jsonMs + indexMs).toFixed(0)} ms before the first result`,
  );
  console.log(
    `new path: open + first match ${firstQueryMs.toFixed(1)} ms → ${firstMatch?.record.name ?? 'none'}`,
  );
  console.log('');

  const allQueries: number[] = [];
  for (const [method, samples] of [...timed.calls].sort((a, b) => b[1].length - a[1].length)) {
    if (method === 'size') continue;
    allQueries.push(...samples);
    console.log(line(`${method}`, samples));
  }
  console.log(line('all port queries', allQueries));
  console.log(line('match (end to end)', matchSamples));
  console.log(`  ${matched}/${identities.length} candidates matched`);
  console.log(`  heap growth during ${identities.length} matches: ${heapGrowth.toFixed(1)} MB`);
  console.log('');

  // --- worst cases: the fuzzy fallback scans a whole country, and a token shared
  // by thousands of names also hydrates a big pool. Both are algorithm costs the
  // in-memory store had too; measured here so the report is not cherry-picked.
  const countrySamples: number[] = [];
  for (const code of ['US', 'CN', 'IN', 'ID']) {
    const started = performance.now();
    const rows = await inner.countryRecords(code);
    countrySamples.push(performance.now() - started);
    console.log(`worst case countryRecords(${code}): ${rows.length} rows ${countrySamples.at(-1)!.toFixed(1)} ms`);
  }
  const tokenSamples: number[] = [];
  for (const token of ['national', 'state', 'university', 'technology']) {
    const started = performance.now();
    const rows = await inner.tokenRecords(nameTokens(token));
    tokenSamples.push(performance.now() - started);
    console.log(`worst case tokenRecords("${token}"): ${rows.length} rows ${tokenSamples.at(-1)!.toFixed(1)} ms`);
  }
  console.log(
    `worst-case p95: country ${percentile(countrySamples, 0.95).toFixed(1)} ms, ` +
      `token ${percentile(tokenSamples, 0.95).toFixed(1)} ms`,
  );
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
