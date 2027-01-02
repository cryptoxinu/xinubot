-- A tracker can follow a sheet online too, for as long as nobody else can open it (L94, R-629). Its row names the account
-- and the file there in the place of a folder. A check goes only with a table made anew. No table points at this one.
CREATE TABLE sheet_links_next (
  space TEXT NOT NULL,
  collection TEXT NOT NULL,
  -- known: a list was read from it, and nobody asked for more. held: it waits for another version of the file, or for the
  -- owner. ended: what it knew was deleted, and the owner has yet to hear of it.
  state TEXT NOT NULL CHECK (state IN ('known', 'on', 'held', 'ended')),
  -- shared: somebody else can open it, or nobody can say who can. review: what came while that was so waits for the
  -- owner's yes. account: the account has to be signed in again.
  why TEXT CHECK (why IN ('gone', 'unreadable', 'outside', 'shape', 'undone', 'shared', 'review', 'account')),
  -- What the next step is: the first one, one that takes the sheet as it stands, or an ordinary one.
  next TEXT NOT NULL CHECK (next IN ('first', 'fresh', 'step')),
  folder_id TEXT,
  account_id TEXT,
  file_id TEXT,
  -- The way to it in its folder, or the name of a sheet online.
  rel_path TEXT NOT NULL,
  -- Where in the file the table is, and which column goes into which field.
  place TEXT NOT NULL CHECK (json_valid(place)),
  columns TEXT NOT NULL CHECK (json_valid(columns)),
  -- The changes by which lists out of this file came in before it was followed.
  fills TEXT NOT NULL CHECK (json_valid(fills)),
  -- Size and time of the file at the last look, or its version at the service, and the digest that was dealt with last.
  seen TEXT,
  tag TEXT NOT NULL,
  -- Null: nobody else could open it. Empty: somebody could, and the owner has to see what that would change. Else what
  -- they were shown: with a '?' before it while they have not answered, and without one once they said yes to it.
  agreed TEXT,
  -- The last step that wrote something: its change, when, and how much.
  last TEXT CHECK (last IS NULL OR json_valid(last)),
  thread_id TEXT,
  card_id TEXT,
  -- The run or the device that asked for it.
  asked_by TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (space, collection),
  CHECK ((folder_id IS NULL) <> (account_id IS NULL)),
  CHECK ((account_id IS NULL) = (file_id IS NULL))
) STRICT;
INSERT INTO sheet_links_next (space, collection, state, why, next, folder_id, rel_path, place, columns, fills, seen, tag,
  last, thread_id, card_id, asked_by, created_at)
SELECT space, collection, state, why, next, folder_id, rel_path, place, columns, fills, seen, tag, last, thread_id,
  card_id, asked_by, created_at FROM sheet_links ORDER BY rowid;
DROP TABLE sheet_links;
ALTER TABLE sheet_links_next RENAME TO sheet_links;
