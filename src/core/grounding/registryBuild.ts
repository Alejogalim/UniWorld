/**
 * Build-time description of data/registry.sqlite.
 *
 * The app never parses data/universities*.json: `scripts/build-registry-db.ts`
 * turns those records into one SQLite file, and the runtime only issues the
 * handful of index lookups the matcher needs (see RegistryPort in ../ports).
 *
 * Everything here is pure (no bun:sqlite, no fs) so the build script, the test
 * adapter and the audit script all generate identical rows from the same
 * records. The lookup keys are the ones `RorStore` used to build in memory:
 * `normalizedName()` for names/aliases, `normalizeText()` for acronyms and for
 * the full-name lookup, `domainCandidates()` for domains and `nameTokens()`
 * for the fuzzy pool. Nothing is normalized at query time, so every lookup is
 * one indexed SELECT.
 */
import { domainCandidates, hostOf, nameTokens, normalizeText, normalizedName } from '../normalize';
import { isUniversityRecord, normalizeRorId } from './rorStore';
import type { UniversityRecord } from './types';

/** `name_key.kind`: the matcher's NameEntry reason, as a small integer. */
export const KIND = { name: 0, alias: 1, acronym: 2 } as const;
export type NameKindCode = (typeof KIND)[keyof typeof KIND];
export const REASON_BY_KIND = ['name', 'alias', 'acronym'] as const;

/**
 * A name key row serves up to two lookups: the stopword-stripped key
 * (`kind_norm`) and the full key (`kind_full`). They are often different
 * strings, but acronyms and short names produce the same string twice, so one
 * row carries both — each with its own reason, because the same record can
 * reach the same key through its name and through its acronym.
 */

export const REGISTRY_SCHEMA_VERSION = 1;

/**
 * One file, no triggers: it is written once at build time and opened read-only
 * at runtime. `institution.id` is the record order from the JSON (1-based), so
 * lookups that used to preserve insertion order still do (ORDER BY inst).
 */
export const REGISTRY_SCHEMA_SQL = `
CREATE TABLE institution (
  id INTEGER PRIMARY KEY,
  ror_id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  aliases TEXT NOT NULL,
  acronyms TEXT NOT NULL,
  domains TEXT NOT NULL,
  types TEXT,
  country_code TEXT NOT NULL,
  country_name TEXT NOT NULL,
  continent TEXT,
  city TEXT,
  lat REAL,
  lng REAL,
  website TEXT
);
CREATE INDEX institution_country ON institution(country_code);

CREATE TABLE domain_key (
  candidate TEXT NOT NULL,
  inst INTEGER NOT NULL,
  PRIMARY KEY (candidate, inst)
) WITHOUT ROWID;

CREATE TABLE token_key (
  token TEXT NOT NULL,
  inst INTEGER NOT NULL,
  PRIMARY KEY (token, inst)
) WITHOUT ROWID;

CREATE TABLE name_key (
  key TEXT NOT NULL,
  inst INTEGER NOT NULL,
  kind_norm INTEGER,
  kind_full INTEGER,
  PRIMARY KEY (key, inst)
) WITHOUT ROWID;

CREATE VIRTUAL TABLE institution_fts USING fts5(
  name,
  aliases,
  acronyms,
  content='institution',
  content_rowid='id',
  tokenize='unicode61 remove_diacritics 2'
);
`;

export interface InstitutionRow {
  id: number;
  ror_id: string;
  name: string;
  aliases: string;
  acronyms: string;
  domains: string;
  types: string | null;
  country_code: string;
  country_name: string;
  continent: string | null;
  city: string | null;
  lat: number | null;
  lng: number | null;
  website: string | null;
}

export interface KeyRow {
  key: string;
  inst: number;
  /** Reason for the stopword-stripped lookup, null when this key does not serve it. */
  kind_norm: NameKindCode | null;
  /** Reason for the full-name lookup, null when this key does not serve it. */
  kind_full: NameKindCode | null;
}

export interface InstKeyRow {
  value: string;
  inst: number;
}

export interface RegistryRows {
  institutions: InstitutionRow[];
  domains: InstKeyRow[];
  tokens: InstKeyRow[];
  names: KeyRow[];
}

/** Dedupe by normalized ROR id, first part wins (the old `fromParts` rule). */
export function mergeRegistryParts(parts: { continent: string; data: unknown }[]): UniversityRecord[] {
  const records: UniversityRecord[] = [];
  const seen = new Set<string>();
  for (const part of parts) {
    if (!Array.isArray(part.data)) {
      throw new Error(`universities-${part.continent}.json must be an array`);
    }
    for (const record of part.data.filter(isUniversityRecord)) {
      const id = normalizeRorId(record.ror_id);
      if (seen.has(id)) continue;
      seen.add(id);
      records.push(record);
    }
  }
  if (records.length === 0) {
    throw new Error('universities split files contain no valid records');
  }
  return records;
}

/**
 * Rows for every index the matcher reads. Records keep their input order and
 * duplicates (by normalized ROR id) are dropped first-wins, so the file is the
 * exact deduped registry the app used to build in memory.
 */
export function registryRows(records: readonly UniversityRecord[]): RegistryRows {
  const institutions: InstitutionRow[] = [];
  const domains: InstKeyRow[] = [];
  const tokens: InstKeyRow[] = [];
  const names: KeyRow[] = [];
  const seen = new Set<string>();

  for (const record of records) {
    const rorId = normalizeRorId(record.ror_id);
    if (seen.has(rorId)) continue;
    seen.add(rorId);
    const id = institutions.length + 1;

    institutions.push({
      id,
      ror_id: rorId,
      name: record.name,
      aliases: JSON.stringify(record.aliases ?? []),
      acronyms: JSON.stringify(record.acronyms ?? []),
      domains: JSON.stringify(record.domains ?? []),
      types: null,
      country_code: record.country_code,
      country_name: record.country_name,
      continent: record.continent ?? null,
      city: record.city ?? null,
      lat: record.lat ?? null,
      lng: record.lng ?? null,
      website: record.website ?? null,
    });

    // Domains: the registrable candidate of every listed domain plus the
    // website host. The matcher looks up both the host and its registrable
    // candidate, so indexing only the registrable form returns the same set
    // (checked for every host in the data) at half the rows.
    const seenDomains = new Set<string>();
    const addDomain = (value: string) => {
      const candidates = domainCandidates(value.toLowerCase());
      const candidate = candidates[candidates.length - 1];
      if (!candidate || seenDomains.has(candidate)) return;
      seenDomains.add(candidate);
      domains.push({ value: candidate, inst: id });
    };
    for (const domain of record.domains ?? []) addDomain(domain);
    const websiteHost = record.website ? hostOf(record.website) : null;
    if (websiteHost) addDomain(websiteHost);

    // Name keys: first reason wins per (record, key) and lookup, as before.
    const recordKeys = new Map<string, KeyRow>();
    const addName = (value: string, kind: NameKindCode) => {
      const normKey = kind === KIND.acronym ? normalizeText(value) : normalizedName(value);
      if (normKey) {
        const existing = recordKeys.get(normKey);
        if (existing) {
          existing.kind_norm ??= kind;
        } else {
          const row: KeyRow = { key: normKey, inst: id, kind_norm: kind, kind_full: null };
          recordKeys.set(normKey, row);
          names.push(row);
        }
      }
      const fullKey = normalizeText(value);
      if (fullKey) {
        const existing = recordKeys.get(fullKey);
        if (existing) {
          existing.kind_full ??= kind;
        } else {
          const row: KeyRow = { key: fullKey, inst: id, kind_norm: null, kind_full: kind };
          recordKeys.set(fullKey, row);
          names.push(row);
        }
      }
    };
    addName(record.name, KIND.name);
    for (const alias of record.aliases ?? []) addName(alias, KIND.alias);
    for (const acronym of record.acronyms ?? []) addName(acronym, KIND.acronym);

    // Fuzzy pool: tokens of name + aliases, plus acronym tokens.
    const seenTokens = new Set<string>();
    const addTokens = (value: string) => {
      for (const token of nameTokens(value)) {
        if (seenTokens.has(token)) continue;
        seenTokens.add(token);
        tokens.push({ value: token, inst: id });
      }
    };
    addTokens([record.name, ...(record.aliases ?? [])].join(' '));
    for (const acronym of record.acronyms ?? []) addTokens(acronym);
  }

  return { institutions, domains, tokens, names };
}
