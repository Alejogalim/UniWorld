import type { Profile, SearchInput, UniResult } from '../core/contracts';
import { canonicalJson } from '../core/normalize';
import type { CachedSearch, ProfileStore, SearchCache, SqlClient } from '../core/ports';

/** 64-bit FNV-1a as 16 hex chars: stable across runs, platforms and key order. */
function stableHash(value: string): string {
  const mask = 0xffffffffffffffffn;
  const prime = 0x100000001b3n;
  let hash = 0xcbf29ce484222325n;
  for (let i = 0; i < value.length; i++) {
    hash ^= BigInt(value.charCodeAt(i));
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, '0');
}

/**
 * The profile fields the finder's ranking actually reads (scoring.ts): two
 * students with the same careers, scope and filters but different grades,
 * languages or citizenship must never share cached results.
 */
export function profileKey(profile: Profile | null | undefined): string {
  if (!profile) return 'none';
  return stableHash(
    canonicalJson({
      program: profile.program,
      grades: profile.grades ?? null,
      languages: [...(profile.languages ?? [])]
        .map((language) => `${language.lang}:${language.level}`)
        .sort(),
      primaryLang: profile.primaryLang,
      citizenship: profile.citizenship ?? null,
      residence: profile.residence ?? null,
    }),
  );
}

export function searchKeyParts(
  input: SearchInput,
  profile?: Profile | null,
): {
  careers_json: string;
  scope_json: string;
  filters_json: string;
} {
  return {
    careers_json: JSON.stringify([...input.careers].map((c) => c.trim()).filter(Boolean).sort()),
    scope_json: JSON.stringify(input.scope),
    // `filters_json` is the cache key column; it also carries the profile hash so
    // the row can only be read back for the same student profile.
    filters_json: JSON.stringify({ filters: input.filters, profile: profileKey(profile) }),
  };
}

interface SearchRow {
  results_json: string;
  rejected_count: number | string;
  created_at: string;
}

/**
 * SQL-backed search cache (table `uni_search`, Design §6). The row key includes
 * a hash of the profile the search ran with, so a profile edit (grades,
 * languages, citizenship) can never serve another student's — or an older
 * version of this student's — results.
 */
export class SqlSearchCache implements SearchCache {
  constructor(
    private readonly sql: SqlClient,
    private readonly profile?: ProfileStore,
  ) {}

  private async key(input: SearchInput) {
    const profile = this.profile ? await this.profile.get() : null;
    return searchKeyParts(input, profile);
  }

  async get(input: SearchInput): Promise<CachedSearch | null> {
    const parts = await this.key(input);
    const rows = await this.sql.query<SearchRow>(
      'SELECT results_json, rejected_count, created_at FROM uni_search ' +
        'WHERE careers_json = ? AND scope_json = ? AND filters_json = ? ' +
        'ORDER BY id DESC LIMIT 1',
      [parts.careers_json, parts.scope_json, parts.filters_json],
    );
    const row = rows[0];
    if (!row) return null;
    try {
      const results = JSON.parse(row.results_json) as UniResult[];
      return {
        results,
        rejectedCount: Number(row.rejected_count),
        createdAt: row.created_at,
      };
    } catch {
      return null;
    }
  }

  async put(input: SearchInput, value: CachedSearch): Promise<void> {
    const parts = await this.key(input);
    // One row per key: delete the previous result set before inserting so the
    // table stays bounded (no unbounded duplicate rows per key).
    await this.sql.execute(
      'DELETE FROM uni_search WHERE careers_json = ? AND scope_json = ? AND filters_json = ?',
      [parts.careers_json, parts.scope_json, parts.filters_json],
    );
    await this.sql.execute(
      'INSERT INTO uni_search (careers_json, scope_json, filters_json, created_at, results_json, rejected_count) ' +
        'VALUES (?, ?, ?, ?, ?, ?)',
      [
        parts.careers_json,
        parts.scope_json,
        parts.filters_json,
        value.createdAt,
        JSON.stringify(value.results),
        value.rejectedCount,
      ],
    );
  }
}
