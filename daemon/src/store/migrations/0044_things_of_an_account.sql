-- The things of a maker's account (L92d). `ref` is what the maker calls the device: a thing of the home has none, as the
-- program that speaks with it knows it by our own id.
ALTER TABLE house_devices ADD COLUMN ref TEXT;
-- When an act of the owner's on this part was confirmed first. Until then a described thing says "Try it".
ALTER TABLE house_parts ADD COLUMN tried_at INTEGER;
-- One device of a maker is one of ours, whichever of two accounts tells of it.
CREATE UNIQUE INDEX house_devices_by_ref ON house_devices (driver, ref) WHERE ref IS NOT NULL;
CREATE INDEX house_devices_by_account ON house_devices (account_id) WHERE account_id IS NOT NULL;

-- The kind of an account is an open list, which stands in code: the registry stops a start with a kind that nobody has
-- registered. The table of the first version checks it against fourteen, and a check goes only with a table made anew.
-- No table points at this one. A later migration that makes it anew carries its columns, its checks and its index.
CREATE TABLE accounts_next (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'acc_*' AND length(id) = 30),
  space TEXT NOT NULL,
  kind TEXT NOT NULL,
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
