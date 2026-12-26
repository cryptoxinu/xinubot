-- Long work, and "not yet" (L87). Rules: docs/plan/lanes/L87-long-work.md.

-- One row for each leg of a run that works in legs. `ended_at` alone: the leg is over and its checkpoint is still to be
-- written. With `checkpoint_digest`: whether the next one may begin is still to be decided. So a crash at any point goes on
-- from what stands here. The words of the checkpoint are a message of the thread, and only its digest is here.
CREATE TABLE run_legs (
  run_id TEXT NOT NULL REFERENCES runs,
  leg INTEGER NOT NULL CHECK (leg > 0),
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  steps INTEGER CHECK (steps >= 0),
  ended_by TEXT CHECK (ended_by IN ('step_limit', 'repeated_call', 'failure_limit', 'deadline', 'end')),
  checkpoint_digest TEXT,
  spent_micro INTEGER CHECK (spent_micro >= 0),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (run_id, leg),
  CHECK ((ended_at IS NULL) = (ended_by IS NULL)),
  CHECK (checkpoint_digest IS NULL OR ended_at IS NOT NULL)
) STRICT;

-- The hour that the owner named for the end of this run. Unlike `deadline_at` it does not move while the run waits.
ALTER TABLE runs ADD COLUMN until_at INTEGER;

-- What a bot was asked for and no tool can do yet: a count for each tool, operation and day in a thread. Both names come from
-- the tool's own table, so no word of the owner is ever here.
CREATE TABLE wishes (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'wsh_*' AND length(id) = 30),
  day TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('not_built')),
  tool TEXT NOT NULL,
  operation TEXT NOT NULL,
  lane TEXT,
  count INTEGER NOT NULL CHECK (count > 0),
  thread_id TEXT NOT NULL REFERENCES threads,
  created_at INTEGER NOT NULL,
  UNIQUE (thread_id, day, tool, operation)
) STRICT;
