-- The talk of a call (R-697): how it stands, and what is said, line by line. Names: docs/plan/07-contracts.md, section 13.27.

-- One row for each call that was dialled or taken. `run_id`: a run of its own that no worker has, so that a phone can
-- follow this call and nothing else by it.
CREATE TABLE call_talks (
  call_id TEXT PRIMARY KEY NOT NULL CHECK (call_id GLOB 'act_*' AND length(call_id) = 30),
  way TEXT NOT NULL CHECK (way IN ('out', 'in')),
  run_id TEXT NOT NULL UNIQUE,
  thread_id TEXT NOT NULL,
  -- The number of the newest event of the phone service that is written down here. Each is taken once.
  cursor INTEGER NOT NULL DEFAULT 0,
  -- Rises with each change of a line, so that a device knows whether it has them all.
  rev INTEGER NOT NULL DEFAULT 0,
  since INTEGER,
  needs TEXT CHECK (needs IN ('who', 'urgent', 'asked')),
  needs_until INTEGER,
  owner TEXT CHECK (owner IN ('called', 'on')),
  owner_by TEXT CHECK (owner_by IN ('app', 'phone')),
  waits INTEGER NOT NULL DEFAULT 0 CHECK (waits IN (0, 1)),
  agreed TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(agreed)),
  left_open TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(left_open)),
  is_kept INTEGER NOT NULL DEFAULT 0 CHECK (is_kept IN (0, 1)),
  -- What its parts have cost, once it is over and that is known.
  costs TEXT CHECK (costs IS NULL OR json_valid(costs)),
  ended_at INTEGER,
  created_at INTEGER NOT NULL
) STRICT;

-- What is said while a call runs. No copy of this database that leaves it has these rows, and none outlives its call here.
CREATE TABLE call_lines_now (
  call_id TEXT NOT NULL,
  n INTEGER NOT NULL,
  rev INTEGER NOT NULL,
  -- Of the phone service or of ours: the same words told twice are one line.
  line_key TEXT NOT NULL,
  who TEXT NOT NULL CHECK (who IN ('bot', 'them', 'owner', 'note')),
  text TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('hearing', 'said', 'cut')),
  at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (call_id, n),
  UNIQUE (call_id, line_key)
) STRICT;

-- The same lines of calls that are over, where the owner wants to keep them.
CREATE TABLE call_lines (
  call_id TEXT NOT NULL,
  n INTEGER NOT NULL,
  rev INTEGER NOT NULL,
  line_key TEXT NOT NULL,
  who TEXT NOT NULL CHECK (who IN ('bot', 'them', 'owner', 'note')),
  text TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('said', 'cut')),
  at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (call_id, n),
  UNIQUE (call_id, line_key)
) STRICT;
