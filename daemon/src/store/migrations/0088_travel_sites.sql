-- L89d: what the places of a taught task offered, and how often a site was asked.
-- Rules: docs/plan/lanes/L89-taught-tasks.md.

-- One row of a comparison. Every figure in it was read by code from the page that `capture` shows, and a value that the
-- page did not hold in a form that code can read is in `fields` alone, as the page said it. Kept for 30 days.
CREATE TABLE task_offers (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'ofr_*' AND length(id) = 30),
  run_id TEXT NOT NULL REFERENCES runs,
  -- The id of its place in the task.
  source TEXT NOT NULL,
  account TEXT,
  seen_at INTEGER NOT NULL,
  -- How old it was when it was read, where the service says so.
  age INTEGER CHECK (age >= 0),
  kind TEXT NOT NULL,
  fields TEXT NOT NULL CHECK (json_valid(fields)),
  total TEXT CHECK (json_valid(total)),
  points INTEGER CHECK (points >= 0),
  cash TEXT CHECK (json_valid(cash)),
  code TEXT CHECK (code IN ('yes', 'no', 'unknown')),
  link TEXT,
  capture TEXT,
  fresh_until INTEGER NOT NULL,
  -- A row that still answers is copied into the next run, and keeps the time at which it was seen.
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX task_offers_by_run ON task_offers (run_id, source);
CREATE INDEX task_offers_by_age ON task_offers (seen_at);

-- The pace of a site for a person, shared by every bot and run of theirs. `in_work`: the run that looks something up there.
CREATE TABLE site_pace (
  person TEXT NOT NULL,
  origin TEXT NOT NULL,
  last_at INTEGER NOT NULL,
  day TEXT NOT NULL,
  count INTEGER NOT NULL CHECK (count >= 0),
  in_work TEXT,
  -- When it sent the browser away, the newest last.
  refusals TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(refusals)),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (person, origin)
) STRICT;
