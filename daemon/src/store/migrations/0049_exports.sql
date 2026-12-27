-- The exports that the owner has asked for, one row for each. The files lie in `exports/` until a device has them. A row
-- says of which space, for which locks and how it ended, and nothing of what an export holds.
CREATE TABLE exports (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'exp_*' AND length(id) = 30),
  space TEXT NOT NULL,
  -- Who signed, and alone may fetch it.
  device_id TEXT NOT NULL,
  -- The public halves that it is sealed for: `key`, and `recovery` where there is one. They open nothing.
  locks TEXT NOT NULL CHECK (json_valid(locks)),
  state TEXT NOT NULL CHECK (state IN ('waiting', 'making', 'ready', 'saved', 'stopped', 'failed')),
  why TEXT CHECK (why IN ('disk_full', 'purged', 'expired', 'owner', 'damaged', 'restored', 'error')),
  -- How often what was written has been thrown away, because something was purged meanwhile.
  again INTEGER NOT NULL DEFAULT 0,
  -- The moment that it shows.
  taken_at INTEGER,
  size INTEGER,
  sha256 TEXT,
  -- With `disk_full`: the bytes that were missing.
  short INTEGER,
  left_out TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(left_out)),
  ended_at INTEGER,
  created_at INTEGER NOT NULL
) STRICT;
-- One at a time.
CREATE UNIQUE INDEX exports_open ON exports ((1)) WHERE state IN ('waiting', 'making', 'ready');
