-- The lock of this version for the next key of the owner, until `vault_rekey` puts all of them in force at once.
ALTER TABLE vault_versions ADD COLUMN next_owner TEXT CHECK (next_owner IS NULL OR json_valid(next_owner));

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
