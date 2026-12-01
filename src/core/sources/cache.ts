/**
 * Listing cache for source adapters.
 *
 * The cache is keyed by `source` + a hash of the normalized query (never the raw UI state), so
 * two searches that ask the network the same thing share one row. A cached listing is served for
 * 7 days with no network call; after that the source is queried again.
 *
 * The SQLite implementation goes through the Rust `db_source_cache_*` commands, so a search never
 * sends SQL and a failed cache call never fails the search.
 */
import { invoke } from '@tauri-apps/api/core';
import type { ProgrammeRow } from '../contracts';

export const SOURCE_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface CachedListing {
  rows: ProgrammeRow[];
  total: number;
  fetchedAt: string; // ISO date-time of the original fetch
}

export interface SourceCache {
  get(source: string, queryHash: string): Promise<CachedListing | null>;
  put(source: string, queryHash: string, value: CachedListing): Promise<void>;
}

export function cacheKey(source: string, queryHash: string): string {
  return `${source}:${queryHash}`;
}

/** Deterministic 64-bit FNV-1a hash, hex encoded. Stable across processes and runtimes. */
export function hashString(input: string): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= BigInt(input.charCodeAt(i));
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, '0');
}

/** JSON with object keys sorted, so logically equal queries hash equally. */
export function stableKey(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableKey).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableKey(v)}`).join(',')}}`;
}

export function isFresh(fetchedAt: string, nowMs: number, ttlMs = SOURCE_CACHE_TTL_MS): boolean {
  const fetched = Date.parse(fetchedAt);
  if (!Number.isFinite(fetched)) return false;
  return nowMs - fetched >= 0 && nowMs - fetched < ttlMs;
}

export class MemorySourceCache implements SourceCache {
  private readonly entries = new Map<string, CachedListing>();

  async get(source: string, queryHash: string): Promise<CachedListing | null> {
    return this.entries.get(cacheKey(source, queryHash)) ?? null;
  }

  async put(source: string, queryHash: string, value: CachedListing): Promise<void> {
    this.entries.set(cacheKey(source, queryHash), value);
  }
}

/** A `source_cache` row as the Rust store returns it. */
interface SourceRow {
  rows_json: string;
  total: number;
  fetched_at: string;
}

/** SQLite-backed cache for the Tauri app (`source_cache`, migration 009). */
export class SqliteSourceCache implements SourceCache {
  async get(source: string, queryHash: string): Promise<CachedListing | null> {
    try {
      const hit = await invoke<SourceRow | null>('db_source_cache_get', {
        key: cacheKey(source, queryHash),
      });
      if (!hit) return null;
      const parsed = JSON.parse(hit.rows_json) as ProgrammeRow[];
      return Array.isArray(parsed)
        ? { rows: parsed, total: Number(hit.total) || 0, fetchedAt: String(hit.fetched_at) }
        : null;
    } catch {
      return null;
    }
  }

  async put(source: string, queryHash: string, value: CachedListing): Promise<void> {
    try {
      await invoke<void>('db_source_cache_put', {
        row: {
          key: cacheKey(source, queryHash),
          source,
          queryHash,
          rowsJson: JSON.stringify(value.rows),
          total: value.total,
          fetchedAt: value.fetchedAt,
        },
      });
    } catch {
      // A cache write must never fail a search.
    }
  }
}

export const sqliteSourceCache = new SqliteSourceCache();
