-- What code has found in the past weeks that a bot could do better (L27b, rule 35): ids and counts, and no word of what was
-- said. `key` is a digest of what the cases have in common. The rows of a bot and space are made anew each week.
CREATE TABLE learn_findings (
  bot TEXT NOT NULL,
  space TEXT NOT NULL,
  key TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('corrected', 'loaded_corrected', 'other_way', 'series', 'unused')),
  refs TEXT NOT NULL CHECK (json_valid(refs)),
  count INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (bot, space, key)
) STRICT;

-- Which run has loaded which skill, by the key of its setting. A step keeps only a digest of its arguments.
CREATE TABLE skill_loads (
  run_id TEXT NOT NULL REFERENCES runs,
  skill TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (run_id, skill)
) STRICT;
CREATE INDEX skill_loads_by_skill ON skill_loads (skill, created_at);
CREATE TRIGGER skill_loads_of_run AFTER DELETE ON runs BEGIN
  DELETE FROM skill_loads WHERE run_id = OLD.id;
END;
