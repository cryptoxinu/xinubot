-- An account may be of the kind 'files': the part of a suite that reads files in the cloud (L36c). Nothing points at
-- this table with a foreign key, so it is made anew under its own name.
CREATE TABLE accounts_next (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'acc_*' AND length(id) = 30),
  space TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN (
    'suite', 'mail', 'calendar', 'contacts', 'files', 'slack', 'telegram', 'site', 'mcp', 'provider',
    'apple_messages', 'apple_contacts', 'apple_calendar', 'apple_reminders', 'apple_notes')),
  label TEXT NOT NULL,
  origin_url TEXT,
  tier INTEGER,
  state TEXT NOT NULL CHECK (state IN ('ok', 'needs_sign_in', 'removing')),
  paused INTEGER NOT NULL CHECK (paused IN (0, 1)),
  identity_key TEXT,
  binding INTEGER NOT NULL,
  generation INTEGER NOT NULL,
  rev INTEGER NOT NULL,
  config TEXT NOT NULL CHECK (json_valid(config)),
  created_at INTEGER NOT NULL,
  UNIQUE (identity_key),
  CHECK (tier IN (0, 1, 2))
) STRICT;
INSERT INTO accounts_next (id, space, kind, label, origin_url, tier, state, paused, identity_key, binding, generation,
    rev, config, created_at)
  SELECT id, space, kind, label, origin_url, tier, state, paused, identity_key, binding, generation, rev, config,
    created_at FROM accounts ORDER BY rowid;
DROP TABLE accounts;
ALTER TABLE accounts_next RENAME TO accounts;
CREATE UNIQUE INDEX accounts_one_site ON accounts (space, origin_url) WHERE kind = 'site';
