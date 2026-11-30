/**
 * Small helpers shared by the national source adapters (plan W2.B2).
 *
 * Everything here is transport-free: the adapters own their URLs, parsing and mapping, and this
 * module only holds the pieces that must behave identically across sources — scope matching, the
 * 7-day cache handshake, the local filters a source cannot express server-side, and the display
 * normalisations the national registers need (uppercase city names, trailing parentheticals).
 */
import type { ProgrammeQuery, ProgrammeRow, Scope, SourceListResult } from '../contracts';
import { isFresh, type CachedListing, type SourceCache } from './cache';

export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
}

/**
 * Whether a query's scope can contain rows for one country. Adapters are registered with the
 * country they serve, so a scope that excludes it must not hit the network at all.
 */
export function scopeCovers(scope: Scope, code: string, continent: string): boolean {
  if (scope.kind === 'global') return true;
  if (scope.kind === 'continent') return scope.continent === continent;
  return scope.codes.some((c) => c.toUpperCase() === code);
}

/**
 * The only Finder filters a national register cannot express server-side: a hard tuition filter
 * and "taught in a language the student speaks".
 *
 * Free-only is strict, exactly like the Bachelorsportal adapter: a row whose tuition is unknown is
 * not known to be free, so it does not pass. A row with no language listed stays, because the
 * source simply did not publish one.
 */
export function acceptRow(row: ProgrammeRow, query: ProgrammeQuery): boolean {
  if (query.freeOnly && (row.tuition === undefined || row.tuition.amount !== 0)) return false;
  const wanted = query.languages?.filter(Boolean) ?? [];
  if (wanted.length > 0 && row.languages && row.languages.length > 0) {
    const spoken = new Set(wanted.map((l) => l.toLowerCase()));
    if (!row.languages.some((l) => spoken.has(l.toLowerCase()))) return false;
  }
  return true;
}

export function applyLocalFilters(rows: ProgrammeRow[], query: ProgrammeQuery): ProgrammeRow[] {
  return rows.filter((row) => acceptRow(row, query));
}

/** Serves a fresh cached listing (with local filters applied and rows streamed), or null. */
export async function serveCached(
  source: string,
  hash: string,
  query: ProgrammeQuery,
  cache: SourceCache,
  nowMs: number,
  onRow?: (row: ProgrammeRow) => void,
): Promise<SourceListResult | null> {
  const cached: CachedListing | null = await cache.get(source, hash);
  if (!cached || !isFresh(cached.fetchedAt, nowMs)) return null;
  const rows = applyLocalFilters(cached.rows, query);
  for (const row of rows) onRow?.(row);
  return {
    rows,
    total: query.freeOnly ? rows.length : cached.total,
    truncated: cached.total > cached.rows.length,
  };
}

export async function storeListing(
  source: string,
  hash: string,
  cache: SourceCache,
  rows: ProgrammeRow[],
  total: number,
  fetchedAt: string,
): Promise<void> {
  await cache.put(source, hash, { rows, total, fetchedAt });
}

/**
 * The result shape every adapter returns, with the local filters applied. `truncated` is decided by
 * the adapter (it alone knows whether it hit the page or row cap), never guessed from counts.
 */
export function finish(
  rows: ProgrammeRow[],
  sourceTotal: number,
  truncated: boolean,
  query: ProgrammeQuery,
): SourceListResult {
  const visible = applyLocalFilters(rows, query);
  return {
    rows: visible,
    total: query.freeOnly ? visible.length : sourceTotal,
    truncated,
  };
}

/** "Université Clermont Auvergne (Clermont-Ferrand - 63)" → "Université Clermont Auvergne". */
export function stripTrailingParenthetical(value: string): string {
  return value.replace(/\s*\([^()]*\)\s*$/, '').trim();
}

/** CRICOS location cities are uppercase ("ST LUCIA", "CALLAGHAN"): "St Lucia", "Callaghan". */
export function titleCaseCity(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (trimmed !== trimmed.toUpperCase()) return trimmed; // already mixed case
  return trimmed
    .toLowerCase()
    .split(/(\s+|-)/)
    .map((part) => (/^\s+$|^-$/.test(part) ? part : part.charAt(0).toUpperCase() + part.slice(1)))
    .join('');
}

/** "156" → 36; a course's advertised length in weeks, rounded to whole months (30-day weeks). */
export function monthsFromWeeks(weeks: number | undefined): number | undefined {
  if (!Number.isFinite(weeks) || (weeks as number) <= 0) return undefined;
  return Math.max(1, Math.round((weeks as number) / 4.345));
}

/** "7 semesters" → 42, "3 years" → 36, "4-year course" → 48, "18 months" → 18. */
export function monthsFromDurationText(text: string | undefined): number | undefined {
  if (!text) return undefined;
  const lower = text.toLowerCase().replace(/½/g, '.5');
  let months = 0;
  const years = /(\d+(?:\.\d+)?)[\s-]*(?:years?|yrs?)\b/.exec(lower);
  const semesters = /(\d+(?:\.\d+)?)[\s-]*(?:semesters?|sem\.?)\b/.exec(lower);
  const monthPart = /(\d+(?:\.\d+)?)[\s-]*(?:months?|mos?)\b/.exec(lower);
  if (years) months += Math.round(Number(years[1]) * 12);
  if (semesters) months += Math.round(Number(semesters[1]) * 6);
  if (monthPart) months += Math.round(Number(monthPart[1]));
  return months > 0 ? months : undefined;
}

/** A row date string as shown by the source, trimmed; empty strings become undefined. */
export function asShown(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}
