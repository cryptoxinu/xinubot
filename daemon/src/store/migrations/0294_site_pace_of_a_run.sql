-- L89d: which run looked at which site is a row of its own, so that a purge of a run takes what that run left and nothing of
-- another one. The pace of a site is what all of its rows say together.

-- The old rows named no run, so nobody could say which of them a purge has to take. They go. They only counted the looks of
-- a day and the refusals of a week, so at most a site is asked a little more often on the day of the update.
DROP TABLE site_pace;
CREATE TABLE site_pace (
  person TEXT NOT NULL,
  origin TEXT NOT NULL,
  run_id TEXT NOT NULL REFERENCES runs,
  last_at INTEGER NOT NULL,
  -- How often this run looked there on its last day.
  day TEXT NOT NULL,
  count INTEGER NOT NULL CHECK (count >= 0),
  -- It looks there now.
  in_work INTEGER NOT NULL DEFAULT 0 CHECK (in_work IN (0, 1)),
  -- When the site sent it away, the newest last.
  refusals TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(refusals)),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (person, origin, run_id)
) STRICT;
