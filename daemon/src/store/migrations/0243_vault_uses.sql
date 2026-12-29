-- What a bot used out of the vault, and how it went (L82). It holds no value. It goes with its item.
CREATE TABLE vault_uses (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'act_*'),
  item_id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version > 0),
  bot TEXT NOT NULL,
  run_id TEXT NOT NULL,
  -- Whoever is below it reads what it has read, so the values are looked for in all of them.
  root_id TEXT NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('owner', 'job_fired', 'other')),
  place TEXT NOT NULL CHECK (json_valid(place)),
  account_id TEXT,
  under TEXT NOT NULL CHECK (under IN ('once', 'always')),
  -- `sent` is written before the value goes out: a stop after it leaves something that is never sent again by itself.
  phase TEXT NOT NULL CHECK (phase IN ('asked', 'released', 'sent', 'over')),
  outcome TEXT,
  created_at INTEGER NOT NULL,
  ended_at INTEGER,
  CHECK ((phase = 'over') = (outcome IS NOT NULL))
) STRICT;
CREATE INDEX vault_uses_by_item ON vault_uses (item_id, created_at);
CREATE INDEX vault_uses_by_root ON vault_uses (root_id);
