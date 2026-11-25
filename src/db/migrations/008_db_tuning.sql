-- Read-path tuning indexes (wave 3). The uni_search index covers the cache key
-- lookup (get) and the same-key DELETE used by upsert.
CREATE INDEX IF NOT EXISTS idx_uni_search_key ON uni_search (careers_json, scope_json, filters_json, id);
CREATE INDEX IF NOT EXISTS idx_counselor_session_status ON counselor_session (status, id);
CREATE INDEX IF NOT EXISTS idx_career_path_saved ON career_path (saved, id);
