-- Undo for whatever a bot does with a file of the owner (R-535): a change, a move, a file that it put there, and what it
-- moved to the Trash. The table is made anew because a check cannot be changed.
CREATE TABLE kept_new (
  -- No number twice: a row that goes leaves nothing behind that the next one could take for its own.
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  folder_id TEXT NOT NULL,
  -- change: other bytes stand there. move: it stands at `moved_to` now. made: it came out of a workspace.
  kind TEXT NOT NULL DEFAULT 'change' CHECK (kind IN ('change', 'move', 'made', 'trash')),
  path TEXT NOT NULL,
  moved_to TEXT,
  -- The file beside it that takes part in the exchange, until it is known what became of it.
  temporary TEXT,
  -- Null: the bot made the file. What went to the Trash is kept as a copy in `kept/<id>-<created_at>/`.
  old_blob TEXT,
  -- Of a change the bytes that were written; else the digest of everything that was moved, as `tree.ts` makes it.
  new_digest TEXT NOT NULL,
  -- Folders that were made for what was moved, as [{path, ino}], the innermost first. Undo takes away the empty ones.
  made_folders TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(made_folders)),
  -- Where Undo has put a folder that stood in the place of this one.
  put_aside TEXT,
  -- What the copy in `kept/` takes.
  bytes INTEGER NOT NULL DEFAULT 0,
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
  why TEXT CHECK (why IN ('edited', 'moved', 'taken', 'gone', 'no_room', 'away', 'closed', 'no_access', 'unlike', 'lost',
    'failed')),
  created_at INTEGER NOT NULL
) STRICT;
INSERT INTO kept_new (id, run_id, folder_id, path, temporary, old_blob, new_digest, card_id, not_after, state, asked_at,
  back_card, why, created_at)
SELECT id, run_id, folder_id, path, temporary, old_blob, new_digest, card_id, not_after, state, asked_at, back_card, why,
  created_at FROM kept_files;
DROP TABLE kept_files;
ALTER TABLE kept_new RENAME TO kept_files;
CREATE INDEX kept_files_by_card ON kept_files (card_id, id);
CREATE INDEX kept_files_open ON kept_files (state) WHERE state IN ('kept', 'undo');
CREATE INDEX kept_files_untold ON kept_files (asked_at) WHERE asked_at IS NOT NULL AND back_card IS NULL;
CREATE INDEX kept_files_by_end ON kept_files (not_after);

-- Files in folders of the owner whose text a bot brought from outside, as from the web or a mail (R-535). They stay text
-- from outside for whoever reads them later. The digests name nothing: neither the file nor what it says.
CREATE TABLE outside_files (
  -- Of the path.
  place TEXT NOT NULL,
  folder_id TEXT NOT NULL,
  -- Of the paths of all the folders it lies in: a folder that was closed and opened again has another id.
  within TEXT NOT NULL CHECK (json_valid(within)),
  -- Of the bytes, so that it is known again where the owner has moved it.
  sha256 TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (place, sha256)
) STRICT;
CREATE INDEX outside_files_by_bytes ON outside_files (sha256);
CREATE INDEX outside_files_by_folder ON outside_files (folder_id);
