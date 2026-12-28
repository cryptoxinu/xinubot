-- What the bot notices by itself (L91b): the finds, what became of each, and the card `find`. For the card the table is made
-- anew as 0092 has it, with everything that goes with it. Names: docs/plan/07-contracts.md, section 13.21.

CREATE TABLE finds (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'fnd_*' AND length(id) = 30),
  space TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN (
    'promise', 'waits_for_you', 'no_answer', 'bill', 'renewal', 'delivery', 'birthday', 'expiry', 'conflict', 'meeting',
    'repeat')),
  -- Digests: the thing itself, and those alike.
  subject TEXT NOT NULL,
  class TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('found', 'told', 'yes', 'closed', 'ended', 'not_right', 'dismissed')),
  -- The stage at which it was told last, and what it was worth then.
  stage TEXT NOT NULL CHECK (stage IN ('found', 'soon', 'due')),
  worth INTEGER NOT NULL,
  title TEXT NOT NULL,
  why TEXT NOT NULL,
  quote TEXT,
  named_by TEXT NOT NULL CHECK (named_by IN ('code', 'model')),
  fields TEXT NOT NULL CHECK (json_valid(fields)),
  evidence TEXT NOT NULL CHECK (json_valid(evidence)),
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  prepared TEXT NOT NULL CHECK (json_valid(prepared)),
  account_id TEXT,
  clock INTEGER,
  shows_at INTEGER NOT NULL,
  ends_at INTEGER NOT NULL,
  card_id TEXT,
  told_at INTEGER,
  over_at INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE (space, subject)
) STRICT;
CREATE INDEX finds_open ON finds (space, kind, shows_at) WHERE state IN ('found', 'told', 'yes');
CREATE INDEX finds_by_class ON finds (space, class, created_at);
CREATE INDEX finds_by_card ON finds (card_id) WHERE card_id IS NOT NULL;

CREATE TABLE find_history (
  n INTEGER PRIMARY KEY NOT NULL,
  find_id TEXT NOT NULL REFERENCES finds ON DELETE CASCADE,
  state TEXT NOT NULL CHECK (state IN ('found', 'told', 'yes', 'closed', 'ended', 'not_right', 'dismissed')),
  before TEXT NOT NULL CHECK (before IN ('found', 'told', 'yes', 'closed', 'ended', 'not_right', 'dismissed')),
  by TEXT NOT NULL CHECK (by IN ('code', 'owner', 'bot')),
  device_id TEXT,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX find_history_by_find ON find_history (find_id, n);

CREATE TABLE cards_next (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'crd_*' AND length(id) = 30),
  thread_id TEXT NOT NULL REFERENCES threads,
  run_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN (
    'text', 'question', 'draft', 'approval', 'file', 'progress', 'table', 'trip', 'digest', 'challenge',
    'sign_in', 'proposal', 'grant_renewal', 'notice', 'model_picker', 'view', 'house', 'mandate', 'reminder',
    'files', 'errand', 'screen_help', 'secret_form', 'find')),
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
