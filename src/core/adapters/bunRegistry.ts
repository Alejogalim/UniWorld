/**
 * bun:sqlite implementation of `RegistryPort`, over the same data/registry.sqlite
 * the app ships. Used by the tests, `bun run search` and the audit scripts; the
 * app goes through Rust instead (adapters/tauriRegistry.ts).
 */
import { rmSync } from 'node:fs';
import { Database } from 'bun:sqlite';
import {
  REGISTRY_SCHEMA_SQL,
  REGISTRY_SCHEMA_VERSION,
  REASON_BY_KIND,
  registryRows,
  type RegistryRows,
} from '../grounding/registryBuild';
import type { UniversityRecord } from '../grounding/types';
import type { RegistryCandidate, RegistryNameEntry, RegistryPort } from '../ports';

interface InstitutionDbRow {
  ror_id: string;
  name: string;
  aliases: string;
  acronyms: string;
  domains: string;
  country_code: string;
  country_name: string;
  continent: string | null;
  city: string | null;
  lat: number | null;
  lng: number | null;
  website: string | null;
}

interface CandidateDbRow {
  ror_id: string;
  name: string;
  aliases: string;
  acronyms: string;
  domains: string;
  country_code: string;
  country_name: string;
  website: string | null;
}

interface KindedDbRow extends InstitutionDbRow {
  kind: number;
}

const RECORD_COLUMNS =
  'i.ror_id, i.name, i.aliases, i.acronyms, i.domains, i.country_code, i.country_name, ' +
  'i.continent, i.city, i.lat, i.lng, i.website';
const CANDIDATE_COLUMNS =
  'i.ror_id, i.name, i.aliases, i.acronyms, i.domains, i.country_code, i.country_name, i.website';

function stringArray(text: string): string[] {
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
  } catch {
    return [];
  }
}

function hydrateCandidate(row: CandidateDbRow): RegistryCandidate {
  return {
    ror_id: row.ror_id,
    name: row.name,
    aliases: stringArray(row.aliases),
    acronyms: stringArray(row.acronyms),
    country_code: row.country_code,
    country_name: row.country_name,
    website: row.website,
    domains: stringArray(row.domains),
  };
}

function hydrate(row: InstitutionDbRow): UniversityRecord {
  return {
    ror_id: row.ror_id,
    name: row.name,
    aliases: stringArray(row.aliases),
    acronyms: stringArray(row.acronyms),
    country_code: row.country_code,
    country_name: row.country_name,
    continent: row.continent as UniversityRecord['continent'],
    city: row.city,
    lat: row.lat,
    lng: row.lng,
    website: row.website,
    domains: stringArray(row.domains),
  };
}

function insertRows(db: Database, rows: RegistryRows): void {
  const institution = db.prepare(
    `INSERT INTO institution (id, ror_id, name, aliases, acronyms, domains, types,
      country_code, country_name, continent, city, lat, lng, website)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const domain = db.prepare('INSERT INTO domain_key (candidate, inst) VALUES (?, ?)');
  const token = db.prepare('INSERT INTO token_key (token, inst) VALUES (?, ?)');
  const name = db.prepare(
    'INSERT INTO name_key (key, inst, kind_norm, kind_full) VALUES (?, ?, ?, ?)',
  );
  db.transaction(() => {
    for (const row of rows.institutions) {
      institution.run(
        row.id,
        row.ror_id,
        row.name,
        row.aliases,
        row.acronyms,
        row.domains,
        row.types,
        row.country_code,
        row.country_name,
        row.continent,
        row.city,
        row.lat,
        row.lng,
        row.website,
      );
    }
    for (const row of rows.domains) domain.run(row.value, row.inst);
    for (const row of rows.tokens) token.run(row.value, row.inst);
    for (const row of rows.names) name.run(row.key, row.inst, row.kind_norm, row.kind_full);
  })();
  db.exec(
    'INSERT INTO institution_fts (rowid, name, aliases, acronyms) ' +
      'SELECT id, name, aliases, acronyms FROM institution',
  );
}

/** Writes a fresh registry database, replacing `outPath` if it exists. */
export function writeRegistryDb(records: readonly UniversityRecord[], outPath: string): void {
  // A stale -wal/-shm next to a replaced file would be replayed into the new one.
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      rmSync(outPath + suffix);
    } catch {
      // Missing is fine: this only clears leftovers.
    }
  }
  const db = new Database(outPath, { create: true });
  try {
    db.exec('PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF; PRAGMA page_size = 4096;');
    db.exec(REGISTRY_SCHEMA_SQL);
    insertRows(db, registryRows(records));
    db.exec(`PRAGMA user_version = ${REGISTRY_SCHEMA_VERSION};`);
    db.exec('VACUUM; ANALYZE;');
  } finally {
    db.close();
  }
}

export class BunRegistryStore implements RegistryPort {
  constructor(private readonly db: Database) {}

  async size(): Promise<number> {
    const row = this.db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM institution').get();
    return row?.n ?? 0;
  }

  async byRorId(rorId: string): Promise<UniversityRecord | null> {
    const row = this.db
      .query<InstitutionDbRow, [string]>(
        `SELECT ${RECORD_COLUMNS} FROM institution i WHERE i.ror_id = ?`,
      )
      .get(rorId);
    return row ? hydrate(row) : null;
  }

  async nameEntries(key: string): Promise<RegistryNameEntry[]> {
    return this.entries(key, 'kind_norm');
  }

  async fullNameEntries(key: string): Promise<RegistryNameEntry[]> {
    return this.entries(key, 'kind_full');
  }

  private entries(key: string, column: 'kind_norm' | 'kind_full'): RegistryNameEntry[] {
    const rows = this.db
      .query<KindedDbRow, [string]>(
        `SELECT ${RECORD_COLUMNS}, k.${column} AS kind FROM name_key k
         JOIN institution i ON i.id = k.inst
         WHERE k.key = ? AND k.${column} IS NOT NULL
         ORDER BY k.inst`,
      )
      .all(key);
    return rows.map((row) => ({
      record: hydrate(row),
      reason: REASON_BY_KIND[row.kind] ?? 'name',
    }));
  }

  async domainRecords(candidates: string[]): Promise<RegistryCandidate[]> {
    if (candidates.length === 0) return [];
    return this.inKeyed(
      `SELECT ${CANDIDATE_COLUMNS} FROM institution i
       WHERE i.id IN (SELECT inst FROM domain_key WHERE candidate IN (${candidates.map(() => '?').join(',')}))
       ORDER BY i.id`,
      candidates,
    );
  }

  async tokenRecords(tokens: string[]): Promise<RegistryCandidate[]> {
    if (tokens.length === 0) return [];
    return this.inKeyed(
      `SELECT ${CANDIDATE_COLUMNS} FROM institution i
       WHERE i.id IN (SELECT inst FROM token_key WHERE token IN (${tokens.map(() => '?').join(',')}))
       ORDER BY i.id`,
      tokens,
    );
  }

  async countryRecords(countryCode: string): Promise<RegistryCandidate[]> {
    const rows = this.db
      .query<CandidateDbRow, [string]>(
        `SELECT ${CANDIDATE_COLUMNS} FROM institution i WHERE i.country_code = ? ORDER BY i.id`,
      )
      .all(countryCode);
    return rows.map(hydrateCandidate);
  }

  private inKeyed(sql: string, values: string[]): RegistryCandidate[] {
    return this.db.query<CandidateDbRow, string[]>(sql).all(...values).map(hydrateCandidate);
  }
}

/** Opens the built registry read-only. Throws when the file is missing. */
export function openBunRegistry(path: string): BunRegistryStore {
  const db = new Database(path, { readonly: true });
  // Memory-mapped reads and a page cache keep the big country/token scans off
  // the syscall path; the file is ~19 MB, so this stays well inside the budget.
  db.exec('PRAGMA mmap_size = 268435456; PRAGMA cache_size = -32768;');
  return new BunRegistryStore(db);
}

/** In-memory registry for tests: same schema and rows as the built file. */
export function createRegistryFromRecords(records: readonly UniversityRecord[]): BunRegistryStore {
  const db = new Database(':memory:');
  db.exec(REGISTRY_SCHEMA_SQL);
  insertRows(db, registryRows(records));
  return new BunRegistryStore(db);
}
