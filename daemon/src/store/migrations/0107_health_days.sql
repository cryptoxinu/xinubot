-- The owner's own numbers from the phone, one a day (R-642). In no backup set, and nothing here says more than the number.
CREATE TABLE health_days (
  kind TEXT NOT NULL CHECK (kind IN ('steps', 'sleep', 'pulse', 'training')),
  -- A day of the owner's calendar, 2027-01-19.
  day TEXT NOT NULL,
  -- NULL: Health has none for this day any more. Without the row an older look that comes late would bring its number back.
  value INTEGER CHECK (value BETWEEN 1 AND 1000000),
  unit TEXT NOT NULL CHECK (unit IN ('count', 'minutes', 'bpm')),
  -- When the phone read it. A later look replaces an earlier one, in whatever order they arrive.
  read_at INTEGER NOT NULL,
  device_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (kind, day)
) STRICT;

-- The runs that had such a number before them, from the first step that says so. What they made goes to no cloud model, into
-- no backup set, and with a purge. It is known here also after a night has taken their steps.
CREATE TABLE health_runs (
  run_id TEXT PRIMARY KEY NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
CREATE TRIGGER health_runs_of_step AFTER INSERT ON steps
WHEN EXISTS (SELECT 1 FROM json_each(NEW.labels, '$.privateSources') WHERE value = 'health_days') BEGIN
  INSERT OR IGNORE INTO health_runs (run_id, created_at) VALUES (NEW.run_id, NEW.created_at);
END;
CREATE TRIGGER health_runs_of_labels AFTER UPDATE OF labels ON steps
WHEN EXISTS (SELECT 1 FROM json_each(NEW.labels, '$.privateSources') WHERE value = 'health_days') BEGIN
  INSERT OR IGNORE INTO health_runs (run_id, created_at) VALUES (NEW.run_id, NEW.created_at);
END;
