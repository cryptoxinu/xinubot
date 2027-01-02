-- How this Mac is and what was last known of it (L85b): the rows of its readiness, its battery, a restart that was
-- prepared and the start of the Mac that was seen last. It is about this Mac alone and holds no word of anybody.
CREATE TABLE host_state (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL CHECK (json_valid(value)),
  created_at INTEGER NOT NULL
) STRICT;
