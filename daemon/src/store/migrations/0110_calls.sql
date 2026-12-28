-- Calls to businesses (L97, first half): the card of one call, the calls, the number at which the owner is reached, and the
-- numbers that are never called again. Names: docs/plan/07-contracts.md, sections 2 and 13.27.

CREATE TABLE cards_next (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'crd_*' AND length(id) = 30),
  thread_id TEXT NOT NULL REFERENCES threads,
  run_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN (
    'text', 'question', 'draft', 'approval', 'file', 'progress', 'table', 'trip', 'digest', 'challenge',
    'sign_in', 'proposal', 'grant_renewal', 'notice', 'model_picker', 'view', 'house', 'mandate', 'reminder',
    'files', 'errand', 'screen_help', 'secret_form', 'call')),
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

-- One row for one sheet, and at most one dialling for one row.
CREATE TABLE calls (
  action_id TEXT PRIMARY KEY NOT NULL CHECK (action_id GLOB 'act_*' AND length(action_id) = 30),
  space TEXT NOT NULL,
  bot TEXT NOT NULL,
  run_id TEXT NOT NULL,
  thread_id TEXT NOT NULL REFERENCES threads,
  card_id TEXT,
  state TEXT NOT NULL CHECK (state IN (
    'preparing', 'offered', 'signed', 'checked', 'dialling', 'connected', 'done', 'failed', 'unknown', 'closed')),
  -- Of the installation when the sheet was made. After a restore it is another, and nothing of before is dialled.
  epoch INTEGER NOT NULL,
  -- What the bot asked for, and what code has proved of it.
  request TEXT NOT NULL CHECK (json_valid(request)),
  sheet TEXT CHECK (sheet IS NULL OR json_valid(sheet)),
  authority TEXT CHECK (authority IS NULL OR json_valid(authority)),
  -- Each look-up, before the sheet and before dialling: its kind, where, when, and the digest of the facts it found.
  looked TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(looked)),
  signed_at INTEGER,
  -- The mark that uses up the signature. It is on the disk before the line is asked to dial.
  dialling_at INTEGER,
  service_id TEXT,
  reservation_id TEXT,
  outcome TEXT CHECK (outcome IN (
    'done', 'cut', 'voicemail', 'busy', 'no_answer', 'failed', 'not_called', 'closed', 'unknown')),
  seconds INTEGER,
  cost_micro INTEGER,
  look_ups INTEGER NOT NULL DEFAULT 0,
  look_ups_micro INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX calls_under_way ON calls (state) WHERE state IN ('signed', 'checked', 'dialling', 'connected');
CREATE INDEX calls_by_thread ON calls (thread_id);
-- Whatever the code above it does: a call that was dialled is never one that can be dialled.
CREATE TRIGGER calls_dialled_once BEFORE UPDATE OF state, dialling_at ON calls
WHEN OLD.dialling_at IS NOT NULL
  AND (NEW.dialling_at IS NOT OLD.dialling_at OR NEW.state IN ('preparing', 'offered', 'signed', 'checked'))
BEGIN
  SELECT RAISE(ABORT, 'this call was dialled');
END;

-- `proved` is the one in force; `asked` waits for its code.
CREATE TABLE call_callbacks (
  state TEXT PRIMARY KEY NOT NULL CHECK (state IN ('asked', 'proved')),
  name TEXT NOT NULL,
  number TEXT NOT NULL,
  code_digest TEXT,
  tries INTEGER NOT NULL DEFAULT 0,
  at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

-- Who does not want to be called, without the number. The ledger beside the backups has the same lines.
CREATE TABLE call_stops (
  salt TEXT PRIMARY KEY NOT NULL,
  digest TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
