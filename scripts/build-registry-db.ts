/**
 * Builds data/registry.sqlite from the ROR records in data/universities.json.
 *
 * The app used to fetch and index the 11 MB JSON on the UI thread; it now ships
 * this file and asks Rust / bun:sqlite for the handful of index lookups the
 * matcher needs. See src/core/grounding/registryBuild.ts for the schema and the
 * keys (identical to the in-memory indexes RorStore used to build).
 *
 * Usage: bun run scripts/build-registry-db.ts [--input <json>] [--out <db>]
 */
import { Database } from 'bun:sqlite';
import { statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { writeRegistryDb } from '../src/core/adapters/bunRegistry';
import { isUniversityRecord } from '../src/core/grounding/rorStore';

const DATA_DIR = path.resolve(import.meta.dir, '..', 'data');
const INPUT_PATH = path.join(DATA_DIR, 'universities.json');
const OUTPUT_PATH = path.join(DATA_DIR, 'registry.sqlite');

function tableCount(db: Database, sql: string): number {
  const row = db.query<{ n: number }, []>(sql).get();
  return row?.n ?? 0;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  let input = INPUT_PATH;
  let out = OUTPUT_PATH;
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index];
    if (flag === '--input') input = path.resolve(argv[++index] ?? '');
    else if (flag === '--out') out = path.resolve(argv[++index] ?? '');
    else throw new Error(`Unknown argument: ${flag}\nUsage: bun run scripts/build-registry-db.ts [--input <json>] [--out <db>]`);
  }

  const started = performance.now();
  const value: unknown = JSON.parse(await readFile(input, 'utf8'));
  if (!Array.isArray(value)) throw new Error(`${input} must be a JSON array`);
  const records = value.filter(isUniversityRecord);
  if (records.length === 0) throw new Error(`${input} contains no valid records`);
  writeRegistryDb(records, out);
  const elapsed = performance.now() - started;

  const inputSize = statSync(input).size;
  const outputSize = statSync(out).size;
  const db = new Database(out, { readonly: true });
  const counts = {
    institutions: tableCount(db, 'SELECT COUNT(*) AS n FROM institution'),
    domains: tableCount(db, 'SELECT COUNT(*) AS n FROM domain_key'),
    tokens: tableCount(db, 'SELECT COUNT(*) AS n FROM token_key'),
    names: tableCount(db, 'SELECT COUNT(*) AS n FROM name_key'),
    fullNames: tableCount(db, 'SELECT COUNT(*) AS n FROM name_key WHERE kind_full IS NOT NULL'),
    ftsRows: tableCount(db, 'SELECT COUNT(*) AS n FROM institution_fts'),
  };
  db.close();

  const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(2)} MB`;
  console.log(`Wrote ${path.relative(process.cwd(), out)} in ${elapsed.toFixed(0)} ms`);
  console.log(`  records: ${counts.institutions} (input ${mb(inputSize)})`);
  console.log(
    `  rows: domains ${counts.domains}, tokens ${counts.tokens}, name keys ${counts.names} ` +
      `(full-name ${counts.fullNames}), fts ${counts.ftsRows}`,
  );
  console.log(`  size: ${mb(outputSize)} (${((outputSize / inputSize) * 100).toFixed(0)}% of the JSON)`);
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
