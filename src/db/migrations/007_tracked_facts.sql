-- The verified deadline fact as it was shown when the university was added or last re-checked, plus
-- when the detail page that produced it was checked. Nullable: rows saved before this migration
-- simply have no fact yet and stay valid.
ALTER TABLE tracked_uni ADD COLUMN deadline_fact_json TEXT;
ALTER TABLE tracked_uni ADD COLUMN checked_at TEXT;
