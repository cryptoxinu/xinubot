-- What stood in a file of the owner before a bot changed it. The row and its reference to the old bytes are written
-- before the file is, so that every change that was made without a question can be taken back.
CREATE TABLE kept_files (
  id INTEGER PRIMARY KEY,
  run_id TEXT NOT NULL,
  folder_id TEXT NOT NULL,
  path TEXT NOT NULL,
  -- Null: the bot made the file.
  old_blob TEXT,
  new_digest TEXT NOT NULL,
  -- The notice with Undo, which names every change of its run.
  card_id TEXT,
  not_after INTEGER NOT NULL,
  -- kept: the file may be written or not. undo: the owner wants it back. left: it was not put back, or cannot be.
  state TEXT NOT NULL CHECK (state IN ('kept', 'written', 'undo', 'undone', 'left')),
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX kept_files_by_card ON kept_files (card_id, id);
CREATE INDEX kept_files_open ON kept_files (state) WHERE state IN ('kept', 'undo');
CREATE INDEX kept_files_by_end ON kept_files (not_after);
