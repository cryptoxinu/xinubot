-- Houses of the owner that stand elsewhere, each reached through a Mac of theirs in it (L30, L92g). `home` is that Mac: the
-- id of its device. Null is the house of the server. A device stands where its link does.
CREATE TABLE house_homes (
  id TEXT PRIMARY KEY NOT NULL REFERENCES devices ON DELETE CASCADE,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
ALTER TABLE house_links ADD COLUMN home TEXT;
ALTER TABLE house_rooms ADD COLUMN home TEXT;
ALTER TABLE house_doing ADD COLUMN home TEXT;

-- What a phone says of itself and a house elsewhere: its last word alone. Where that is stays on the phone (R-485).
CREATE TABLE house_whereabouts (
  device_id TEXT NOT NULL REFERENCES devices ON DELETE CASCADE,
  home TEXT NOT NULL REFERENCES house_homes ON DELETE CASCADE,
  state TEXT NOT NULL CHECK (state IN ('home', 'away', 'unknown')),
  at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (device_id, home)
) STRICT;

-- An order of the owner for a thing whose Mac is away. It is looked at once more when that Mac is back, and done only if it
-- still makes sense then. `log_id`: its row in the log, after which nothing newer may have happened to that value.
CREATE TABLE house_waiting (
  id INTEGER PRIMARY KEY,
  home TEXT NOT NULL REFERENCES house_homes ON DELETE CASCADE,
  part_id TEXT NOT NULL REFERENCES house_parts ON DELETE CASCADE,
  ability TEXT NOT NULL,
  value TEXT NOT NULL CHECK (json_valid(value)),
  needs_signature INTEGER NOT NULL DEFAULT 0,
  quiet INTEGER NOT NULL DEFAULT 0,
  require_group TEXT CHECK (require_group IS NULL OR json_valid(require_group)),
  state TEXT NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'sent', 'ended')),
  dispatch INTEGER,
  cause TEXT NOT NULL,
  log_id INTEGER NOT NULL,
  until INTEGER NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX house_waiting_current ON house_waiting(part_id, ability) WHERE state = 'waiting';
