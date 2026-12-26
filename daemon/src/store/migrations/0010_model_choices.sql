-- `model_picker` is a kind of card, which the table of the first version refuses. SQLite changes a CHECK only with a new
-- table. A later migration that makes `cards` anew starts from the table as it is by then, not from that of the first
-- version: it carries every kind, column, index and trigger of all the migrations before it. Whoever renumbers or joins
-- two of them compares their lists. `migration.test.ts` shows how to test it: a filled store of the version before,
-- with its rows, order, indexes and keys compared.
CREATE TABLE cards_next (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'crd_*' AND length(id) = 30),
  thread_id TEXT NOT NULL REFERENCES threads,
  run_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN (
    'text', 'question', 'draft', 'approval', 'file', 'progress', 'table', 'trip', 'digest', 'challenge',
    'sign_in', 'proposal', 'grant_renewal', 'notice', 'model_picker')),
  state TEXT NOT NULL CHECK (state IN ('open', 'resolved', 'expired', 'superseded', 'dismissed', 'lost')),
  body TEXT NOT NULL CHECK (json_valid(body)),
  created_by TEXT NOT NULL CHECK (created_by IN ('bot', 'engine')),
  action_id TEXT,
  labels TEXT NOT NULL CHECK (json_valid(labels)),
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

-- Who worked in a run in the place of a model that the owner chose, where no line of the talk says it at once: in work
-- that nobody watched, and in background work of a talk until its next answer tells it (R-126).
ALTER TABLE runs ADD COLUMN stand_ins TEXT CHECK (json_valid(stand_ins));
CREATE INDEX runs_with_stand_ins ON runs (thread_id) WHERE stand_ins IS NOT NULL;

-- What the owner chose for one message, for one talk and for everyone. What a bot has of its own stands in its file,
-- and what a space has in the entries of its providers that the owner signed (R-148).
CREATE TABLE model_choices (
  scope_kind TEXT NOT NULL CHECK (scope_kind IN ('message', 'thread', 'everyone')),
  -- A thread; for a message the device and the id with which that sends it; empty for everyone.
  scope_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('talk', 'write_out', 'background', 'vision')),
  -- { refs, mode, headroomPct? }
  choice TEXT NOT NULL CHECK (json_valid(choice)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (scope_kind, scope_id, role)
) STRICT;

-- One change of the owner's: shown first when it is for everyone, and with what takes it back once it holds.
CREATE TABLE model_changes (
  id TEXT PRIMARY KEY NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('shown', 'applied', 'undone')),
  scope_kind TEXT NOT NULL CHECK (scope_kind IN ('message', 'thread', 'bot', 'everyone')),
  scope_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('talk', 'write_out', 'background', 'vision')),
  -- What was asked for, with the digest of all that it was shown over.
  asked TEXT NOT NULL CHECK (json_valid(asked)),
  digest TEXT,
  -- Every choice that it changed, as it was and as it became.
  steps TEXT NOT NULL CHECK (json_valid(steps)),
  -- The talk in which it was asked for, if it was in one.
  thread_id TEXT,
  -- The card that shows it, with its yes or its way back.
  card_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX model_changes_by_thread ON model_changes (thread_id);

-- With a talk or a message goes what was chosen for it, whoever takes it away.
CREATE TRIGGER model_choices_of_thread AFTER DELETE ON threads BEGIN
  DELETE FROM model_choices WHERE scope_kind = 'thread' AND scope_id = OLD.id;
  DELETE FROM model_changes WHERE scope_kind = 'thread' AND scope_id = OLD.id;
  UPDATE model_changes SET thread_id = NULL, card_id = NULL,
    steps = (SELECT json_group_array(json(s.value)) FROM json_each(steps) s
             WHERE NOT (s.value ->> '$.scope' = 'thread' AND s.value ->> '$.id' = OLD.id))
  WHERE thread_id = OLD.id;
END;
CREATE TRIGGER model_choices_of_message AFTER DELETE ON messages
WHEN OLD.device_id IS NOT NULL AND OLD.client_op_id IS NOT NULL BEGIN
  DELETE FROM model_choices WHERE scope_kind = 'message' AND scope_id = OLD.device_id || ':' || OLD.client_op_id;
  DELETE FROM model_changes WHERE scope_kind = 'message' AND scope_id = OLD.device_id || ':' || OLD.client_op_id;
END;
