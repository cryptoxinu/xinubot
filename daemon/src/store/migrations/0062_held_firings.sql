-- When a device says a firing by itself, so that it can be told in time that this is no longer right.
ALTER TABLE held_firings ADD COLUMN due_at INTEGER;
-- It says it only when nothing came from here by then, as only the daemon can look at its condition.
ALTER TABLE held_firings ADD COLUMN is_backup INTEGER NOT NULL DEFAULT 0 CHECK (is_backup IN (0, 1));
-- The newest event when it was last found to be wrong. It stays until the device says what it holds now.
ALTER TABLE held_firings ADD COLUMN outdated_since INTEGER;
