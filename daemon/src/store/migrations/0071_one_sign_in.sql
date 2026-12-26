-- `accounts.tier` said by which of three ways somebody signs in. Nothing read it: whether a login is kept stands in the
-- vault (R-310), and what a site needs for one in `config` (R-619). A check of the table names the column, so it goes only
-- with a table made anew. No table points at this one. A later migration that makes it anew carries its columns, its
-- checks and its index.
CREATE TABLE accounts_next (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'acc_*' AND length(id) = 30),
  space TEXT NOT NULL,
  kind TEXT NOT NULL,
  label TEXT NOT NULL,
  origin_url TEXT,
  state TEXT NOT NULL CHECK (state IN ('ok', 'needs_sign_in', 'removing')),
  paused INTEGER NOT NULL CHECK (paused IN (0, 1)),
  identity_key TEXT,
  binding INTEGER NOT NULL,
  generation INTEGER NOT NULL,
  rev INTEGER NOT NULL,
  config TEXT NOT NULL CHECK (json_valid(config)),
  created_at INTEGER NOT NULL,
  UNIQUE (identity_key)
) STRICT;
INSERT INTO accounts_next (id, space, kind, label, origin_url, state, paused, identity_key, binding, generation, rev,
  config, created_at)
SELECT id, space, kind, label, origin_url, state, paused, identity_key, binding, generation, rev, config, created_at
FROM accounts ORDER BY rowid;
DROP TABLE accounts;
ALTER TABLE accounts_next RENAME TO accounts;
CREATE UNIQUE INDEX accounts_one_site ON accounts (space, origin_url) WHERE kind = 'site';

-- One sign-in with a login that the owner gives on their device, from the tap to its one outcome (L18a). It is written
-- before anything happens, so that the phone, the card and the run read the same, after a crash too. It holds no value, no
-- token, no text and no address of a page.
CREATE TABLE sign_ins (
  -- The attempt that the owner signs for.
  id TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL,
  card_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  run_id TEXT,
  -- The tab, and the document in it that the owner had in front of them.
  lease_id TEXT NOT NULL,
  document TEXT NOT NULL,
  -- That of the account when it began.
  binding INTEGER NOT NULL,
  -- Rises with each change.
  generation INTEGER NOT NULL,
  -- The names of all its stages in the helper: each of them can stop it.
  stages TEXT NOT NULL CHECK (json_valid(stages)),
  codes INTEGER NOT NULL,
  is_to_keep INTEGER NOT NULL CHECK (is_to_keep IN (0, 1)),
  phase TEXT NOT NULL CHECK (phase IN ('waiting', 'released', 'sent', 'code', 'confirm', 'over')),
  outcome TEXT,
  ends_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  ended_at INTEGER,
  CHECK ((phase = 'over') = (outcome IS NOT NULL)),
  CHECK ((phase = 'over') = (ended_at IS NOT NULL))
) STRICT;
CREATE INDEX sign_ins_card ON sign_ins (card_id);
CREATE UNIQUE INDEX sign_ins_one_open ON sign_ins (account_id) WHERE phase <> 'over';
CREATE TRIGGER sign_ins_end_once BEFORE UPDATE ON sign_ins WHEN OLD.phase = 'over'
BEGIN SELECT RAISE (ABORT, 'a sign-in has one outcome'); END;

-- Where a run comes from is said once, and "nobody" is an answer like the others: from the column alone it could not be
-- told from a run that has not been asked yet, and a second writer could have made it the owner's. A run that takes up an
-- order again has only its root above it, and is held to that one as a child is to its parent.
ALTER TABLE runs ADD COLUMN is_origin_said INTEGER NOT NULL DEFAULT 0 CHECK (is_origin_said IN (0, 1));
UPDATE runs SET is_origin_said = 1;
DROP TRIGGER runs_origin_stays;
DROP TRIGGER runs_origin_of_parent;
CREATE TRIGGER runs_origin_stays BEFORE UPDATE OF origin, is_origin_said ON runs
WHEN OLD.state <> 'queued' OR OLD.is_origin_said = 1 OR NEW.is_origin_said = 0
BEGIN SELECT RAISE (ABORT, 'where a run comes from is fixed'); END;
CREATE TRIGGER runs_origin_of_parent BEFORE UPDATE OF origin ON runs
WHEN NEW.origin <> 'other' AND coalesce(NEW.parent_id, nullif(NEW.root_id, NEW.id)) IS NOT NULL
  AND NEW.origin IS NOT (SELECT a.origin FROM runs a WHERE a.id = coalesce(NEW.parent_id, nullif(NEW.root_id, NEW.id)))
BEGIN SELECT RAISE (ABORT, 'a run below another one comes from where that one does'); END;
