-- The screens that bots compose (R-401): each view, its revisions, and what stands in its controls.
-- Names: docs/plan/07-contracts.md, section 2.

-- A card of the kind `view`. A list of values in a CHECK is changed by writing the table anew.
CREATE TABLE cards_next (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'crd_*' AND length(id) = 30),
  thread_id TEXT NOT NULL REFERENCES threads,
  run_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN (
    'text', 'question', 'draft', 'approval', 'file', 'progress', 'table', 'trip', 'digest', 'challenge',
    'sign_in', 'proposal', 'grant_renewal', 'notice', 'model_picker', 'view')),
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
INSERT INTO cards_next (id, thread_id, run_id, kind, state, body, created_by, action_id, labels, resolved_by,
    resolved_at, created_at)
  SELECT id, thread_id, run_id, kind, state, body, created_by, action_id, labels, resolved_by, resolved_at, created_at
  FROM cards ORDER BY rowid;
DROP TABLE cards;
ALTER TABLE cards_next RENAME TO cards;
CREATE INDEX cards_by_thread ON cards (thread_id);
CREATE INDEX cards_open ON cards (state) WHERE state = 'open';
CREATE INDEX cards_by_action ON cards (action_id) WHERE action_id IS NOT NULL;
CREATE INDEX cards_by_kind ON cards (kind, created_at);
CREATE INDEX cards_by_run ON cards (run_id) WHERE run_id IS NOT NULL;

CREATE TABLE views (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'vw_*' AND length(id) = 29),
  bot TEXT NOT NULL,
  space TEXT NOT NULL,
  thread_id TEXT NOT NULL REFERENCES threads,
  -- No reference: a later migration that makes `cards` anew would drop a table that these rows point at, and fail.
  card_id TEXT NOT NULL,
  rev INTEGER NOT NULL CHECK (rev > 0),
  title TEXT NOT NULL,
  body TEXT NOT NULL CHECK (json_valid(body)),
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  origin TEXT NOT NULL CHECK (origin IN ('trusted', 'untrusted')),
  kept_at INTEGER,
  name TEXT,
  places TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(places)),
  shared_with TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(shared_with)),
  removed_at INTEGER,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX views_by_thread ON views (thread_id);
CREATE UNIQUE INDEX views_by_card ON views (card_id);

-- A view that is not kept goes with its card. Whoever makes `cards` anew makes this trigger anew too.
CREATE TRIGGER views_of_card AFTER DELETE ON cards BEGIN
  DELETE FROM views WHERE card_id = OLD.id AND kept_at IS NULL;
END;

CREATE TABLE view_revs (
  view_id TEXT NOT NULL REFERENCES views ON DELETE CASCADE,
  rev INTEGER NOT NULL CHECK (rev > 0),
  body TEXT NOT NULL CHECK (json_valid(body)),
  by TEXT NOT NULL CHECK (by IN ('bot', 'owner', 'code')),
  change TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (view_id, rev)
) STRICT;

CREATE TABLE view_state (
  view_id TEXT PRIMARY KEY NOT NULL REFERENCES views ON DELETE CASCADE,
  state TEXT NOT NULL CHECK (json_valid(state)),
  rev INTEGER NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

-- The taps on a view of the last hour are counted, and the newest is looked at, before another starts a run.
CREATE INDEX messages_of_taps ON messages (thread_id, created_at) WHERE role = 'owner' AND source = 'system';
