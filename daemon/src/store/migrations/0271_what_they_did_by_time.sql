-- Removed because the owner had lost it: what was done on it says nothing of them any more. Of one that they put away it does.
ALTER TABLE devices ADD COLUMN lost INTEGER NOT NULL DEFAULT 0 CHECK (lost IN (0, 1));
-- Before each run code reads the newest acts of the owner (R-695). Without these it walks every row of a year.
CREATE INDEX actions_of_theirs ON actions (space, tool, operation, created_at)
  WHERE (authorised_by IS NULL OR authorised_by GLOB 'approval:*' OR authorised_by GLOB 'answer:*'
  OR facts ->> '$.order' IS NOT NULL);
-- What has to do with one person, so that a habit of every week is found beside hundreds of acts with others.
CREATE INDEX actions_by_guest ON actions (space, target ->> '$.attendees[0]', created_at) WHERE tool = 'calendar';
CREATE INDEX actions_by_second_guest ON actions (space, target ->> '$.attendees[1]', created_at) WHERE tool = 'calendar';
CREATE INDEX actions_by_third_guest ON actions (space, target ->> '$.attendees[2]', created_at) WHERE tool = 'calendar';
CREATE INDEX drafts_by_person ON drafts (space, context ->> '$.recipients[0].handle' COLLATE NOCASE, created_at);
CREATE INDEX style_events_by_person ON style_events (space, recipients ->> '$[0]' COLLATE NOCASE, created_at);
CREATE INDEX drafts_by_action ON drafts (action_id) WHERE action_id IS NOT NULL;
CREATE INDEX drafts_by_space ON drafts (space, created_at);
CREATE INDEX style_events_by_space ON style_events (space, created_at);
CREATE INDEX home_changes_by_run ON home_changes (run_id) WHERE run_id IS NOT NULL;
