import { invoke } from '@tauri-apps/api/core';
import type { CachedPage, PageCache } from '../core/ports';

interface PageRow {
  url: string;
  title: string | null;
  text: string;
  html: string | null;
  fetched_at: string;
}

/**
 * Raw page cache (table `page_cache`, migrations 004 + 005) behind the Rust `db_page_cache_*`
 * commands. The TTL is enforced by the fetcher, so stale rows are simply ignored and reused.
 *
 * Both `text` and `html` are written: the fetcher serves a cached page only when it has HTML
 * (link discovery needs the anchors), so dropping `html` turned the cache into a guaranteed miss
 * on every repeat visit.
 */
export class TauriPageCache implements PageCache {
  async get(url: string): Promise<CachedPage | null> {
    const row = await invoke<PageRow | null>('db_page_cache_get', { url });
    if (!row) return null;
    return {
      url: row.url,
      title: row.title,
      text: row.text,
      html: row.html ?? undefined,
      fetchedAt: row.fetched_at,
    };
  }

  async put(url: string, page: CachedPage): Promise<void> {
    await invoke<void>('db_page_cache_put', {
      row: {
        url,
        title: page.title,
        text: page.text,
        html: page.html ?? null,
        fetchedAt: page.fetchedAt,
      },
    });
  }
}
