-- The source of a save and the chip in force can have different audiences.
-- Empty means shared. Older events have no such evidence.
ALTER TABLE events ADD COLUMN vault_chip_thread TEXT;
CREATE TRIGGER events_keep_chip_thread BEFORE UPDATE OF vault_chip_thread ON events
BEGIN SELECT RAISE (ABORT, 'events is append-only'); END;
