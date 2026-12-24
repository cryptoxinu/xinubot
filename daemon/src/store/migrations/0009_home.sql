-- The history of `home/` as rows, so that finding the last change of a file does not read the whole history. The commits
-- are what counts; a row says nothing that its commit does not say.
CREATE TABLE home_changes (
  n INTEGER PRIMARY KEY,
  change_id TEXT NOT NULL UNIQUE,
  commit_id TEXT NOT NULL UNIQUE,
  verb TEXT NOT NULL CHECK (verb IN ('create', 'edit', 'remove', 'accept', 'revert', 'import', 'forget')),
  actor TEXT NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('owner', 'agent', 'untrusted', 'imported', 'system')),
  proposal_id TEXT,
  run_id TEXT,
  reverts TEXT,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE home_paths (
  path TEXT NOT NULL,
  n INTEGER NOT NULL REFERENCES home_changes,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (path, n)
) STRICT;
CREATE INDEX home_paths_by_change ON home_paths (n);
CREATE INDEX commit_map_by_old ON commit_map (old_commit);

-- What accepting it does, and the digest of that: the same thing rejected once is not asked again.
ALTER TABLE proposals ADD COLUMN change TEXT CHECK (change IS NULL OR json_valid(change));
ALTER TABLE proposals ADD COLUMN digest TEXT;
-- The whole of a long diff; `diff` then holds a short form that names this digest.
ALTER TABLE proposals ADD COLUMN diff_blob TEXT;
CREATE INDEX proposals_by_digest ON proposals (digest, state) WHERE digest IS NOT NULL;
CREATE INDEX proposals_by_diff_blob ON proposals (diff_blob) WHERE diff_blob IS NOT NULL;
CREATE INDEX proposals_by_state ON proposals (state, id);

-- The last run of a bot in a space, and what of a bot has not ended.
CREATE INDEX runs_by_bot ON runs (bot, space, created_at);
