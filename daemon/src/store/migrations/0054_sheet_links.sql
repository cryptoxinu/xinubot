-- The sheet of the owner that a tracker was filled from, and whether it stays in step with it (L94). One for a tracker.
CREATE TABLE sheet_links (
  space TEXT NOT NULL,
  collection TEXT NOT NULL,
  -- known: a list was read from it, and nobody asked for more. held: it waits for another version of the file, or for the
  -- owner. ended: what it knew was deleted, and the owner has yet to hear of it.
  state TEXT NOT NULL CHECK (state IN ('known', 'on', 'held', 'ended')),
  why TEXT CHECK (why IN ('gone', 'unreadable', 'outside', 'shape', 'undone')),
  -- What the next step is: the first one, one that takes the sheet as it stands, or an ordinary one.
  next TEXT NOT NULL CHECK (next IN ('first', 'fresh', 'step')),
  folder_id TEXT NOT NULL,
  rel_path TEXT NOT NULL,
  -- Where in the file the table is, and which column goes into which field.
  place TEXT NOT NULL CHECK (json_valid(place)),
  columns TEXT NOT NULL CHECK (json_valid(columns)),
  -- The changes by which lists out of this file came in before it was followed.
  fills TEXT NOT NULL CHECK (json_valid(fills)),
  -- Size and time of the file at the last look, and the digest of the version that was dealt with last.
  seen TEXT,
  tag TEXT NOT NULL,
  -- The last step that wrote something: its change, when, and how much.
  last TEXT CHECK (last IS NULL OR json_valid(last)),
  thread_id TEXT,
  card_id TEXT,
  -- The run or the device that asked for it.
  asked_by TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (space, collection)
) STRICT;

-- What each line of the sheet held at the last step. Beside it and the row it is seen who has changed a value since.
CREATE TABLE sheet_base (
  space TEXT NOT NULL,
  collection TEXT NOT NULL,
  key TEXT NOT NULL,
  -- Null: the line went with the last step, and only an Undo of that needs it.
  data TEXT CHECK (data IS NULL OR json_valid(data)),
  record_id TEXT,
  -- The revision that the last step left. Another one by now: somebody else has written in the row.
  rev INTEGER NOT NULL,
  -- All that ever stood in the row came from this sheet.
  is_own INTEGER NOT NULL CHECK (is_own IN (0, 1)),
  -- The step that changed this line last, and the line before it.
  change_id TEXT NOT NULL,
  was TEXT CHECK (was IS NULL OR json_valid(was)),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (space, collection, key)
) STRICT;
CREATE INDEX sheet_base_by_record ON sheet_base (record_id) WHERE record_id IS NOT NULL;
