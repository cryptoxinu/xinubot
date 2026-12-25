-- The lock of this version for the next key of the owner, until `vault_rekey` puts all of them in force at once.
ALTER TABLE vault_versions ADD COLUMN next_owner TEXT CHECK (next_owner IS NULL OR json_valid(next_owner));

-- The device that gave this version while the owner was still asked about it. It waits beside the one in force until the
-- owner has answered: then it is put in force, or gone (R-541).
ALTER TABLE vault_versions ADD COLUMN held_by TEXT;
-- The names that such devices gave an item, by the device, for as long.
ALTER TABLE vault_items ADD COLUMN held_names TEXT CHECK (held_names IS NULL OR json_valid(held_names));

-- The public key that a wrap is for, and the word of who held the owner's key then that it may have it.
ALTER TABLE vault_keys ADD COLUMN vault_pub TEXT;
ALTER TABLE vault_keys ADD COLUMN proof TEXT;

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
