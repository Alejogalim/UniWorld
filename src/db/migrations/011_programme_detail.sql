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

-- Plan-44 profile answers (asked once, or inline on the programme page) live on the profile itself.
ALTER TABLE profile ADD COLUMN nationalities_json TEXT NULL;
ALTER TABLE profile ADD COLUMN residence_years INTEGER NULL;
ALTER TABLE profile ADD COLUMN diploma_json TEXT NULL;
ALTER TABLE profile ADD COLUMN language_tests_json TEXT NULL;
ALTER TABLE profile ADD COLUMN intake_year INTEGER NULL;
ALTER TABLE profile ADD COLUMN prior_degree INTEGER NULL;
ALTER TABLE profile ADD COLUMN university_years_completed INTEGER NULL;
ALTER TABLE profile ADD COLUMN budget_json TEXT NULL;
