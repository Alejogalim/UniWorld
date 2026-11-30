-- Counselor v2 (plan 43, W2.C).
-- What the counselor learned lives on the profile, so it survives new conversations
-- and feeds both the chat and the career ideas. Weights are the student's sliders.
ALTER TABLE profile ADD COLUMN counselor_facts_json TEXT;
ALTER TABLE profile ADD COLUMN weights_json TEXT;

-- Career ideas v2: kind, next steps, the English field for the Finder, the
-- code-computed fit, the batch they belong to, and the student's reaction.
ALTER TABLE career_path ADD COLUMN kind TEXT;
ALTER TABLE career_path ADD COLUMN next_steps_json TEXT;
ALTER TABLE career_path ADD COLUMN field_of_study TEXT;
ALTER TABLE career_path ADD COLUMN overall INTEGER;
ALTER TABLE career_path ADD COLUMN facts_json TEXT;
ALTER TABLE career_path ADD COLUMN batch INTEGER NOT NULL DEFAULT 0;
ALTER TABLE career_path ADD COLUMN reaction TEXT;
ALTER TABLE career_path ADD COLUMN reaction_why TEXT;

CREATE INDEX IF NOT EXISTS idx_career_path_session ON career_path (session_id);
