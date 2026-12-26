-- What stood in a file of the owner before a bot changed it. The row and its reference to the old bytes are written
-- before the file is, so that every change that was made without a question can be taken back.
CREATE TABLE kept_files (
  id INTEGER PRIMARY KEY,
  run_id TEXT NOT NULL,
  folder_id TEXT NOT NULL,
  path TEXT NOT NULL,
  -- The file beside it that takes part in the exchange, until it is known what became of it.
  temporary TEXT,
  -- Null: the bot made the file.
  old_blob TEXT,
  new_digest TEXT NOT NULL,
  -- The notice with Undo, which names every change of its conversation since the owner closed the one before.
  card_id TEXT,
  not_after INTEGER NOT NULL,
  -- kept: the file may be written or not. crossed: it holds other bytes, and nobody knows whether it was written.
  -- undo: the owner wants it back. left: the owner changed it since.
  state TEXT NOT NULL CHECK (state IN ('kept', 'written', 'crossed', 'undo', 'undone', 'left')),
  -- When Undo was pressed: one press is told of in one notice, which is `back_card`.
  asked_at INTEGER,
  back_card TEXT,
  -- Why it is not back yet, or was left.
  why TEXT CHECK (why IN ('edited', 'gone', 'no_room', 'away', 'closed', 'no_access', 'unlike', 'lost', 'failed')),
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX kept_files_by_card ON kept_files (card_id, id);
CREATE INDEX kept_files_open ON kept_files (state) WHERE state IN ('kept', 'undo');
CREATE INDEX kept_files_untold ON kept_files (asked_at) WHERE asked_at IS NOT NULL AND back_card IS NULL;
CREATE INDEX kept_files_by_end ON kept_files (not_after);
