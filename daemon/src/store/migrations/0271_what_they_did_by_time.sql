-- Removed because the owner had lost it: what was done on it says nothing of them any more. Of one that they put away it does.
ALTER TABLE devices ADD COLUMN lost INTEGER NOT NULL DEFAULT 0 CHECK (lost IN (0, 1));
-- Before each run code reads the newest acts of the owner (R-695). Without these it walks every row of a year.
CREATE INDEX actions_by_tool ON actions (space, tool, created_at);
CREATE INDEX drafts_by_action ON drafts (action_id) WHERE action_id IS NOT NULL;
CREATE INDEX drafts_by_space ON drafts (space, created_at);
CREATE INDEX style_events_by_space ON style_events (space, created_at);
CREATE INDEX home_changes_by_run ON home_changes (run_id) WHERE run_id IS NOT NULL;
