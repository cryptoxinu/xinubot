-- Forms on the web that a bot fills in for the owner (L46a). `app_key` is a digest of the space, where the form goes and
-- what it asks: it outlives a purge, so that the same request is known again. `record` is the revision that the owner
-- reads and signs. `press_id`: the action of the last press.
CREATE TABLE errands (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'ern_*' AND length(id) = 30),
  space TEXT NOT NULL,
  bot TEXT NOT NULL,
  run_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  card_id TEXT,
  app_key TEXT NOT NULL,
  form_digest TEXT NOT NULL,
  address TEXT NOT NULL,
  purpose TEXT NOT NULL,
  for_id TEXT,
  origin TEXT NOT NULL,
  by TEXT CHECK (by IS NULL OR json_valid(by)),
  proposed_by TEXT,
  state TEXT NOT NULL CHECK (state IN (
    'proposed', 'planning', 'waiting_owner', 'running', 'puzzle', 'pressed', 'accepted', 'refused_by_site',
    'unconfirmed', 'interrupted', 'handed_over', 'closed')),
  step TEXT NOT NULL CHECK (step IN (
    'proposed', 'sheet', 'working', 'more', 'class', 'preview', 'puzzle', 'sign_in', 'view', 'accepted',
    'unconfirmed', 'refused', 'interrupted', 'handed_over', 'closed')),
  rev INTEGER NOT NULL CHECK (rev >= 0),
  mandate_id TEXT,
  pending_id TEXT,
  signed_rev INTEGER,
  lease_id TEXT,
  plan TEXT NOT NULL CHECK (json_valid(plan)),
  record TEXT CHECK (record IS NULL OR json_valid(record)),
  outcome TEXT CHECK (outcome IS NULL OR json_valid(outcome)),
  reference TEXT,
  pressed_at INTEGER,
  press_id TEXT,
  resolved TEXT CHECK (resolved IN ('arrived', 'not_arrived')),
  follow_up_due INTEGER,
  proof TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(proof)),
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX errands_by_key ON errands (app_key, created_at);
CREATE INDEX errands_by_form ON errands (form_digest, created_at);
CREATE INDEX errands_by_run ON errands (run_id);
CREATE INDEX errands_by_space ON errands (space, created_at);
CREATE INDEX errands_by_mandate ON errands (mandate_id) WHERE mandate_id IS NOT NULL;
CREATE INDEX errands_to_follow ON errands (follow_up_due) WHERE follow_up_due IS NOT NULL;

-- What is typed, by the revision that the owner reads. Of a file the digest stands in `value`.
CREATE TABLE errand_lines (
  errand_id TEXT NOT NULL REFERENCES errands ON DELETE CASCADE,
  rev INTEGER NOT NULL,
  field TEXT NOT NULL,
  page INTEGER NOT NULL,
  label TEXT NOT NULL,
  value TEXT NOT NULL,
  source TEXT NOT NULL CHECK (json_valid(source)),
  state TEXT NOT NULL CHECK (state IN ('planned', 'typed', 'read_back', 'released')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (errand_id, rev, field)
) STRICT;

-- Whatever can reach the site, written down before it happens. `fields`: the digest of the value of each field in it.
CREATE TABLE errand_releases (
  errand_id TEXT NOT NULL REFERENCES errands ON DELETE CASCADE,
  n INTEGER NOT NULL CHECK (n > 0),
  rev INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('fill', 'file', 'step', 'final')),
  page INTEGER NOT NULL,
  fields TEXT NOT NULL CHECK (json_valid(fields)),
  action_id TEXT,
  state TEXT NOT NULL CHECK (state IN ('planned', 'dispatched', 'done', 'unknown')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (errand_id, n)
) STRICT;
CREATE UNIQUE INDEX errand_releases_by_action ON errand_releases (action_id) WHERE action_id IS NOT NULL;

-- The card `errand`. See 0010 for how the table is made anew, and 0011, 0016, 0031, 0034 and 0057 for what else it has.
CREATE TABLE cards_next (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'crd_*' AND length(id) = 30),
  thread_id TEXT NOT NULL REFERENCES threads,
  run_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN (
    'text', 'question', 'draft', 'approval', 'file', 'progress', 'table', 'trip', 'digest', 'challenge',
    'sign_in', 'proposal', 'grant_renewal', 'notice', 'model_picker', 'view', 'house', 'mandate', 'reminder',
    'files', 'errand')),
  state TEXT NOT NULL CHECK (state IN ('open', 'resolved', 'expired', 'superseded', 'dismissed', 'lost')),
  body TEXT NOT NULL CHECK (json_valid(body)),
  created_by TEXT NOT NULL CHECK (created_by IN ('bot', 'engine')),
  action_id TEXT,
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  -- The body in words, made by code, for an app that does not know the kind yet.
  fallback TEXT,
  resolved_by TEXT,
  resolved_at INTEGER,
  created_at INTEGER NOT NULL
) STRICT;
INSERT INTO cards_next (rowid, id, thread_id, run_id, kind, state, body, created_by, action_id, labels, fallback,
  resolved_by, resolved_at, created_at)
SELECT rowid, id, thread_id, run_id, kind, state, body, created_by, action_id, labels, fallback, resolved_by,
  resolved_at, created_at
FROM cards ORDER BY rowid;
DROP TABLE cards;
ALTER TABLE cards_next RENAME TO cards;
CREATE INDEX cards_by_thread ON cards (thread_id);
CREATE INDEX cards_open ON cards (state) WHERE state = 'open';
CREATE INDEX cards_by_action ON cards (action_id) WHERE action_id IS NOT NULL;
CREATE INDEX cards_by_kind ON cards (kind, created_at);
CREATE INDEX cards_by_run ON cards (run_id) WHERE run_id IS NOT NULL;
CREATE INDEX cards_by_file ON cards (json_extract(body, '$.blob')) WHERE kind = 'file';
CREATE INDEX cards_by_answer ON cards (resolved_by) WHERE resolved_by IS NOT NULL;
-- As 0011 has it: a trigger goes with its table.
CREATE TRIGGER views_of_card AFTER DELETE ON cards BEGIN
  DELETE FROM views WHERE card_id = OLD.id AND kept_at IS NULL;
END;
