-- Programme detail page (W3.B, plan 44).
-- Shared, diploma-neutral detail per listing row, plus the fingerprint of every page it read so a
-- refresh re-extracts only changed pages. Personal verdicts are computed on device and never stored here.
CREATE TABLE IF NOT EXISTS programme_detail_cache (
  row_key          TEXT PRIMARY KEY,
  key              TEXT NOT NULL,
  detail_json      TEXT NOT NULL,
  fingerprints_json TEXT NOT NULL,
  checked_at       TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_programme_detail_checked_at ON programme_detail_cache (checked_at);

-- Plan-44 profile answers asked inline on the detail page ("one more answer"), stored per field so they
-- survive the next open without migrating the base profile table.
CREATE TABLE IF NOT EXISTS profile_detail_answer (
  field      TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
