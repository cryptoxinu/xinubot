-- Whose words the file of a tracker holds, and the write of a row that made it from a template (L24, rule 44).
ALTER TABLE collections ADD COLUMN origin TEXT NOT NULL DEFAULT 'owner'
  CHECK (origin IN ('owner', 'agent', 'untrusted', 'imported', 'system'));
ALTER TABLE collections ADD COLUMN made_by TEXT;
ALTER TABLE records ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0;
-- What each value of a revision may be shown to, the device that wrote it, and the one change it is a part of: the 200
-- rows of a file go back with one Undo.
ALTER TABLE record_history ADD COLUMN labels TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(labels));
ALTER TABLE record_history ADD COLUMN device_id TEXT;
ALTER TABLE record_history ADD COLUMN change_id TEXT NOT NULL DEFAULT '';
CREATE INDEX record_history_by_change ON record_history (change_id);
CREATE INDEX record_history_by_run ON record_history (run_id) WHERE run_id IS NOT NULL;
CREATE INDEX record_history_by_device ON record_history (device_id) WHERE device_id IS NOT NULL;
