import { DETAIL_CACHE_TTL_MS, PAGE_CACHE_TTL_MS, SEARCH_CACHE_TTL_MS } from '../core/config';
import type { SqlClient } from '../core/ports';

/**
 * Deletes expired cache rows only (Design §14 TTLs). Counselor, career and
 * tracked-uni data is never touched: it is the student's own record.
 * Timestamps are stored as ISO strings, so the cutoff is an ISO string too.
 */
export async function pruneCaches(sql: SqlClient, now: Date = new Date()): Promise<void> {
  await sql.execute('DELETE FROM page_cache WHERE fetched_at < ?', [
    new Date(now.getTime() - PAGE_CACHE_TTL_MS).toISOString(),
  ]);
  await sql.execute('DELETE FROM uni_search WHERE created_at < ?', [
    new Date(now.getTime() - SEARCH_CACHE_TTL_MS).toISOString(),
  ]);
  await sql.execute('DELETE FROM uni_detail_cache WHERE checked_at < ?', [
    new Date(now.getTime() - DETAIL_CACHE_TTL_MS).toISOString(),
  ]);
}
