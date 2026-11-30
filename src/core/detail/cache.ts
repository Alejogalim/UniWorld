/**
 * Per-programme detail cache (plan 44, W3.B).
 *
 * One row per listing row (`<source>:<sourceKey>`) holding the shared,
 * diploma-neutral `ProgrammeDetail`, the fingerprint of every page the
 * extraction read, and when it was checked. Personal verdicts are never stored
 * here: they depend on the student and are computed on device.
 */
import type { ProgrammeDetail, ProgrammeRow } from '../contracts';

/** A detail is reused for a week; refreshing after that re-checks the pages. */
export const PROGRAMME_DETAIL_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface PageFingerprint {
  url: string;
  /** 64-bit FNV-1a of the page text: a changed page changes its hash. */
  hash: string;
}

export interface CachedProgrammeDetail {
  detail: ProgrammeDetail;
  fingerprints: PageFingerprint[];
  checkedAt: string;
}

export interface ProgrammeDetailCache {
  get(rowKey: string): Promise<CachedProgrammeDetail | null>;
  put(rowKey: string, value: CachedProgrammeDetail): Promise<void>;
}

/** Stable listing identity: the cache survives changes to the official URL. */
export function programmeRowKey(row: ProgrammeRow): string {
  return `${row.source}:${row.sourceKey}`;
}

/** Canonical detail key: the official programme page when one was found. */
export function programmeKey(row: ProgrammeRow, officialUrl: string | null): string {
  return officialUrl ?? programmeRowKey(row);
}

export function fingerprintText(text: string): string {
  const mask = 0xffffffffffffffffn;
  const prime = 0x100000001b3n;
  let hash = 0xcbf29ce484222325n;
  for (let i = 0; i < text.length; i++) {
    hash ^= BigInt(text.charCodeAt(i));
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, '0');
}

export function fingerprintsOf(pages: { url: string; text: string }[]): PageFingerprint[] {
  const seen = new Set<string>();
  const out: PageFingerprint[] = [];
  for (const page of pages) {
    if (!page.url || seen.has(page.url)) continue;
    seen.add(page.url);
    out.push({ url: page.url, hash: fingerprintText(page.text) });
  }
  return out;
}

export function sameFingerprints(a: PageFingerprint[], b: PageFingerprint[]): boolean {
  if (a.length !== b.length) return false;
  const byUrl = new Map(a.map((entry) => [entry.url, entry.hash]));
  return b.every((entry) => byUrl.get(entry.url) === entry.hash);
}

export function cacheIsFresh(checkedAt: string, now: Date): boolean {
  const checked = Date.parse(checkedAt);
  return Number.isFinite(checked) && now.getTime() - checked < PROGRAMME_DETAIL_TTL_MS;
}
