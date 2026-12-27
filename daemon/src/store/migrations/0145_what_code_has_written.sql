-- A tracker that writes into its sheet (L94, rule 12) knows its own words there, also after a stop in the middle of it.
-- What goes into the cells of a line right now, by field: the run in whose name, and the value. It is written down before
-- anything goes out, and gone when it is known what the cells hold.
ALTER TABLE sheet_base ADD COLUMN sent TEXT CHECK (sent IS NULL OR json_valid(sent));
-- What does not go out by itself. `since`: the revision of the row that the line was first held against, so only what was
-- changed after it goes. `told`: which revision of a field the owner has been told of. `over`: which they want in the cell.
-- Both with the words that the cell showed then: other words there were never spoken of.
ALTER TABLE sheet_base ADD COLUMN marks TEXT CHECK (marks IS NULL OR json_valid(marks));

-- The rows whose values code has written with this edit. What it shows of them goes when they do.
ALTER TABLE doc_edits ADD COLUMN records TEXT CHECK (records IS NULL OR json_valid(records));

-- What code has done with the work of runs, as writing their values into a sheet or a changed sheet into its tracker. By
-- this a trigger knows that it would be started by its own work.
CREATE TABLE work_behind (
  -- A run in which code worked, a change of rows, or the key of a firing.
  id TEXT NOT NULL,
  -- A run that has brought it about.
  run_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (id, run_id)
) STRICT;
CREATE INDEX work_behind_by_time ON work_behind (created_at);

-- A link can be held as its step has failed several times in a row. A check goes only with a table made anew. It carries
-- all columns and all kinds of 0070 and 0090, and `failed` beside them. No table points at this one.
CREATE TABLE sheet_links_next (
  space TEXT NOT NULL,
  collection TEXT NOT NULL,
  -- known: a list was read from it, and nobody asked for more. held: it waits for another version of the file, or for the
  -- owner. ended: what it knew was deleted, and the owner has yet to hear of it.
  state TEXT NOT NULL CHECK (state IN ('known', 'on', 'held', 'ended')),
  -- shared: somebody else can open it, or nobody can say who can. review: what came while that was so waits for the
  -- owner's yes. account: the account has to be signed in again. failed: the last step failed several times in a row, and
  -- it is tried again now and then.
  why TEXT CHECK (why IN ('gone', 'unreadable', 'outside', 'shape', 'undone', 'shared', 'review', 'account', 'failed')),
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
  -- in: only from the sheet into the tracker. both: what was changed in the tracker alone goes into its cell, too.
  goes TEXT NOT NULL DEFAULT 'in' CHECK (goes IN ('in', 'both')),
  -- What was tried last: the digest of the version and of all that was to go into it, when, how many cells, and the edit
  -- or why there is none. The same is never tried twice. `into`: the version it went into, until a step has taken the next.
  wrote TEXT CHECK (wrote IS NULL OR json_valid(wrote)),
  PRIMARY KEY (space, collection),
  CHECK ((folder_id IS NULL) <> (account_id IS NULL)),
  CHECK ((account_id IS NULL) = (file_id IS NULL))
) STRICT;
INSERT INTO sheet_links_next (space, collection, state, why, next, folder_id, account_id, file_id, rel_path, place,
  columns, fills, seen, tag, agreed, last, thread_id, card_id, asked_by, created_at, goes, wrote)
SELECT space, collection, state, why, next, folder_id, account_id, file_id, rel_path, place, columns, fills, seen, tag,
  agreed, last, thread_id, card_id, asked_by, created_at, goes, wrote FROM sheet_links ORDER BY rowid;
DROP TABLE sheet_links;
ALTER TABLE sheet_links_next RENAME TO sheet_links;
