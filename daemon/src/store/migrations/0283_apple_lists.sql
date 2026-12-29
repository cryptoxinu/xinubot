-- Only the owner's Mac app has an EventKit store. The server holds its last reading and ordered edits.
CREATE TABLE apple_lists (
  device_id TEXT PRIMARY KEY NOT NULL,
  snapshot TEXT NOT NULL CHECK (json_valid(snapshot)),
  pending TEXT NOT NULL CHECK (json_valid(pending)),
  created_at INTEGER NOT NULL
) STRICT;
CREATE TRIGGER forget_apple_lists AFTER UPDATE OF state, disowned_at, vouched_at, let_in_by ON devices
WHEN NEW.state <> 'enrolled' OR NEW.is_owners <> 1 BEGIN
  DELETE FROM apple_lists WHERE device_id = NEW.id;
END;
