-- The view of a bot's computer (L54): the card with which a bot asks the owner to look at its screen.
-- Names: docs/plan/07-contracts.md, sections 2 and 13.14.

CREATE TABLE cards_next (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'crd_*' AND length(id) = 30),
  thread_id TEXT NOT NULL REFERENCES threads,
  run_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN (
    'text', 'question', 'draft', 'approval', 'file', 'progress', 'table', 'trip', 'digest', 'challenge',
    'sign_in', 'proposal', 'grant_renewal', 'notice', 'model_picker', 'view', 'house', 'mandate', 'reminder',
    'files', 'errand', 'screen_help')),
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

-- Who holds a computer is the state of its gate, not a lease (R-197). Nothing ever took one of this kind.
CREATE TABLE leases_next (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'lse_*' AND length(id) = 30),
  kind TEXT NOT NULL CHECK (kind IN ('tab', 'desktop', 'runtime_session', 'container', 'vm', 'action')),
  run_id TEXT,
  resource TEXT NOT NULL,
  pinned INTEGER NOT NULL CHECK (pinned IN (0, 1)),
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
INSERT INTO leases_next (rowid, id, kind, run_id, resource, pinned, expires_at, created_at)
  SELECT rowid, id, kind, run_id, resource, pinned, expires_at, created_at
  FROM leases WHERE kind <> 'live_view' ORDER BY rowid;
DROP TABLE leases;
ALTER TABLE leases_next RENAME TO leases;
CREATE INDEX leases_by_resource ON leases (kind, resource);
