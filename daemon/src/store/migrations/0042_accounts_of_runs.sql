-- In which accounts a run has read, once a night has taken its steps, whose labels say so until then. What was made of
-- it stays, and the owner can still ask that all from an account goes.
CREATE TABLE run_accounts (
  run_id TEXT NOT NULL REFERENCES runs,
  account_id TEXT NOT NULL,
  -- When the step was made.
  created_at INTEGER NOT NULL,
  PRIMARY KEY (run_id, account_id)
) STRICT;
CREATE INDEX run_accounts_by_account ON run_accounts (account_id);

-- Whoever takes a step away. A label names the account itself or something in it: `acc_…`, `acc_…/<conversation>`.
CREATE TRIGGER run_accounts_of_step AFTER DELETE ON steps BEGIN
  INSERT OR IGNORE INTO run_accounts (run_id, account_id, created_at)
  SELECT OLD.run_id, substr(s.value, 1, 30), OLD.created_at FROM json_each(OLD.labels, '$.privateSources') s
  WHERE s.value GLOB 'acc_*';
END;
