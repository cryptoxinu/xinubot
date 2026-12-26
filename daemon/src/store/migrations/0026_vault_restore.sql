-- `secret_form` is a kind of card. The table is made anew as it is by now, with everything the migrations before gave it.
CREATE TABLE cards_next (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'crd_*' AND length(id) = 30),
  thread_id TEXT NOT NULL REFERENCES threads,
  run_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN (
    'text', 'question', 'draft', 'approval', 'file', 'progress', 'table', 'trip', 'digest', 'challenge',
    'sign_in', 'proposal', 'grant_renewal', 'notice', 'model_picker', 'view', 'house', 'secret_form')),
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
SELECT id, thread_id, run_id, kind, state, body, created_by, action_id, labels, fallback, resolved_by, resolved_at,
  created_at
FROM cards ORDER BY rowid;
DROP TABLE cards;
ALTER TABLE cards_next RENAME TO cards;
CREATE INDEX cards_by_thread ON cards (thread_id);
CREATE INDEX cards_open ON cards (state) WHERE state = 'open';
CREATE INDEX cards_by_action ON cards (action_id) WHERE action_id IS NOT NULL;
CREATE INDEX cards_by_kind ON cards (kind, created_at);
CREATE INDEX cards_by_run ON cards (run_id) WHERE run_id IS NOT NULL;
CREATE INDEX cards_by_file ON cards (json_extract(body, '$.blob')) WHERE kind = 'file';
-- It went with the old table (0011).
CREATE TRIGGER views_of_card AFTER DELETE ON cards BEGIN
  DELETE FROM views WHERE card_id = OLD.id AND kept_at IS NULL;
END;

-- The private half of the owner's key, sealed for the vault key of one device (R-314). Nothing on this Mac opens it.
CREATE TABLE vault_keys (
  -- A device, or `recovery`.
  recipient TEXT NOT NULL,
  -- The id of the vault key it is sealed for.
  key_id TEXT NOT NULL,
  -- That key itself.
  vault_pub TEXT,
  -- Empty once it is revoked.
  wrap TEXT NOT NULL,
  -- The word of who held the owner's key then that it may have it.
  proof TEXT,
  owner_pub TEXT NOT NULL,
  generation INTEGER NOT NULL CHECK (generation > 0),
  -- `waiting`: written before Xinu Host took the public half, so that no key is in use there that nobody holds.
  state TEXT NOT NULL CHECK (state IN ('waiting', 'in_force', 'revoked')),
  created_at INTEGER NOT NULL,
  revoked_at INTEGER,
  PRIMARY KEY (recipient, owner_pub)
) STRICT;

-- The lock of this version for the next key of the owner, until `vault_rekey` puts all of them in force at once.
ALTER TABLE vault_versions ADD COLUMN next_owner TEXT CHECK (next_owner IS NULL OR json_valid(next_owner));

-- The device that gave this version while the owner was still asked about it. It waits beside the one in force until the
-- owner has answered: then it is put in force, or gone (R-541).
ALTER TABLE vault_versions ADD COLUMN held_by TEXT;
-- The names that such devices gave an item, by the device, for as long.
ALTER TABLE vault_items ADD COLUMN held_names TEXT CHECK (held_names IS NULL OR json_valid(held_names));

-- Devices that want to be let into the vault, each with what it signed.
CREATE TABLE vault_asks (
  device_id TEXT PRIMARY KEY NOT NULL,
  vault_pub TEXT NOT NULL,
  ask TEXT NOT NULL CHECK (json_valid(ask)),
  created_at INTEGER NOT NULL
) STRICT;

-- How often the choice for an item was changed. Xinu Host keeps the same number and takes only a newer choice, so that an
-- "Always" that comes late never wins over the "Ask me" that followed it.
ALTER TABLE vault_items ADD COLUMN choice_count INTEGER NOT NULL DEFAULT 0 CHECK (choice_count >= 0);
-- `closing`: this row says less than Xinu Host may still hold. `asked`: a signed choice went there and is not written yet.
ALTER TABLE vault_items ADD COLUMN choice_state TEXT NOT NULL DEFAULT 'held'
  CHECK (choice_state IN ('held', 'closing', 'asked'));
-- The number of the newest signed choice that went to Xinu Host. The answer to an older one does not say that all is held.
ALTER TABLE vault_items ADD COLUMN choice_asked INTEGER NOT NULL DEFAULT 0 CHECK (choice_asked >= 0);
-- The places and bots of the last "Always" that the owner signed.
ALTER TABLE vault_items ADD COLUMN signed_scope TEXT CHECK (json_valid(signed_scope));
CREATE INDEX vault_items_unsettled ON vault_items (id) WHERE choice_state <> 'held';
