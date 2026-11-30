import { PAGE_CACHE_TTL_MS } from '../core/config';
import { SOURCE_CACHE_TTL_MS } from '../core/sources/cache';
import type { SqlClient } from '../core/ports';

/**
 * Runs prune immediately, then every 24 hours. Returns a stopper that clears
 * the interval (for tests / teardown of long-lived sessions).
 */
export function startPruneTimer(prune: () => Promise<void>): () => void {
  void prune().catch(() => {}); // the caller logs; the timer keeps the schedule.
  const timer = setInterval(() => void prune().catch(() => {}), 24 * 60 * 60 * 1000);
  return () => clearInterval(timer);
}
/**
 * Deletes expired cache rows only (Design §14 TTLs). Counselor, career and
 * tracked-uni data is never touched: it is the student's own record.
 * Timestamps are stored as ISO strings, so the cutoff is an ISO string too.
 */
export async function pruneCaches(sql: SqlClient, now: Date = new Date()): Promise<void> {
  await sql.execute('DELETE FROM page_cache WHERE fetched_at < ?', [
    new Date(now.getTime() - PAGE_CACHE_TTL_MS).toISOString(),
  ]);
  await sql.execute('DELETE FROM source_cache WHERE fetched_at < ?', [
    new Date(now.getTime() - SOURCE_CACHE_TTL_MS).toISOString(),
  ]);
}
