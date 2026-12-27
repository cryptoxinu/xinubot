-- The owner's own numbers from the phone, one a day (R-642). In no backup set, and nothing here says more than the number.
CREATE TABLE health_days (
  kind TEXT NOT NULL CHECK (kind IN ('steps', 'sleep', 'pulse', 'training')),
  -- A day of the owner's calendar, 2027-01-19.
  day TEXT NOT NULL,
  value INTEGER NOT NULL CHECK (value BETWEEN 0 AND 1000000),
  unit TEXT NOT NULL CHECK (unit IN ('count', 'minutes', 'bpm')),
  -- When the phone read it. A later look replaces an earlier one, in whatever order they arrive.
  read_at INTEGER NOT NULL,
  device_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (kind, day)
) STRICT;

-- That a run had such a number before it is known also after a night has taken its steps, as with an account.
CREATE TRIGGER run_accounts_of_health AFTER DELETE ON steps BEGIN
  INSERT OR IGNORE INTO run_accounts (run_id, account_id, created_at)
  SELECT OLD.run_id, 'health', OLD.created_at FROM json_each(OLD.labels, '$.privateSources') s
  WHERE s.value = 'health';
END;
