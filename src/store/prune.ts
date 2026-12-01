import { invoke } from '@tauri-apps/api/core';
import { PAGE_CACHE_TTL_MS } from '../core/config';
import { SOURCE_CACHE_TTL_MS } from '../core/sources/cache';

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
 * The cutoffs are computed here from the TTLs and compared in Rust against the
 * ISO timestamps, so the webview sends dates, never a statement.
 */
export async function pruneCaches(now: Date = new Date()): Promise<void> {
  await invoke<void>('db_prune_caches', {
    pageCutoff: new Date(now.getTime() - PAGE_CACHE_TTL_MS).toISOString(),
    sourceCutoff: new Date(now.getTime() - SOURCE_CACHE_TTL_MS).toISOString(),
  });
}
