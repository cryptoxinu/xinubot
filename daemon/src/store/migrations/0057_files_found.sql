-- What was found for one request of a run, and what the owner tapped of it (L47, R-180, R-605). The words, the names and
-- the references are the owner's: they go with their conversation. `goal`: where a chosen file goes, `{"kind": "chat"}`,
-- `{"kind": "work"}` or `{"kind": "draft", "draftId", "rev", "audience"}`. `picked` is the one that was tapped, as its
-- place told of it then, and it can be taken until `until` and once. `is_no`: "None of these".
CREATE TABLE find_picks (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'fpk_*' AND length(id) = 30),
  space TEXT NOT NULL,
  thread_id TEXT NOT NULL REFERENCES threads,
  run_id TEXT NOT NULL,
  card_id TEXT,
  request TEXT NOT NULL,
  words TEXT NOT NULL CHECK (json_valid(words)),
  goal TEXT NOT NULL CHECK (json_valid(goal)),
  candidates TEXT NOT NULL CHECK (json_valid(candidates)),
  searches INTEGER NOT NULL,
  picked TEXT CHECK (json_valid(picked)),
  device_id TEXT,
  picked_at INTEGER,
  until INTEGER,
  used_at INTEGER,
  is_no INTEGER NOT NULL DEFAULT 0 CHECK (is_no IN (0, 1)),
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX find_picks_by_run ON find_picks (run_id);
CREATE INDEX find_picks_by_thread ON find_picks (thread_id);
CREATE INDEX find_picks_by_card ON find_picks (card_id) WHERE card_id IS NOT NULL;
CREATE INDEX find_picks_by_time ON find_picks (space, created_at);

-- The card `files`. See 0010 for how the table is made anew, and 0011, 0016, 0031 and 0034 for what else it has.
CREATE TABLE cards_next (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'crd_*' AND length(id) = 30),
  thread_id TEXT NOT NULL REFERENCES threads,
  run_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN (
    'text', 'question', 'draft', 'approval', 'file', 'progress', 'table', 'trip', 'digest', 'challenge',
    'sign_in', 'proposal', 'grant_renewal', 'notice', 'model_picker', 'view', 'house', 'mandate', 'reminder',
    'files')),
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
INSERT INTO cards_next (id, thread_id, run_id, kind, state, body, created_by, action_id, labels, fallback,
  resolved_by, resolved_at, created_at)
SELECT id, thread_id, run_id, kind, state, body, created_by, action_id, labels, fallback, resolved_by, resolved_at, created_at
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
