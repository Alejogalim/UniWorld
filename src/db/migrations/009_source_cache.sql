-- Listing cache for source adapters (W1.B). One row per source + normalized query hash.
-- `rows_json` is the mapped ProgrammeRow[] exactly as returned to the finder; `total` is the
-- source's reported match count so `truncated` can be recomputed without another request.
CREATE TABLE IF NOT EXISTS source_cache (
  key TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  query_hash TEXT NOT NULL,
  rows_json TEXT NOT NULL,
  total INTEGER NOT NULL,
  fetched_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_source_cache_fetched_at ON source_cache (fetched_at);
CREATE INDEX IF NOT EXISTS idx_source_cache_source ON source_cache (source);
