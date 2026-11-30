-- The Finder now saves the real listing row, not just a name: rechecks and the detail page work
-- from the row itself. Old rows keep their text fields and stay viewable; they have no row yet.
ALTER TABLE tracked_uni ADD COLUMN programme_row_json TEXT;
ALTER TABLE tracked_uni ADD COLUMN programme_key TEXT;

CREATE INDEX IF NOT EXISTS idx_tracked_uni_programme_key ON tracked_uni(programme_key);
