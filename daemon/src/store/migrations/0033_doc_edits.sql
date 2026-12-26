-- One change of a document by a bot, or a file that it made. The row is written before the file is, so that after a stop
-- the bytes at `path` say what became of it.
CREATE TABLE doc_edits (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'dce_*' AND length(id) = 30),
  thread_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  action_id TEXT,
  -- in_place: the file at `path` was replaced. copy: a new file beside a changed one. new: one without a source.
  kind TEXT NOT NULL CHECK (kind IN ('in_place', 'copy', 'new')),
  path TEXT NOT NULL,
  -- The digests of the bytes that were changed, none for a new file, and of those that were written.
  before_tag TEXT,
  after_tag TEXT NOT NULL,
  -- What the owner reads of it: at most the first 200 lines.
  diff TEXT NOT NULL CHECK (json_valid(diff)),
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  -- The flag in the file that asks for a full calculation was set by this edit or one before it.
  own_flag INTEGER NOT NULL CHECK (own_flag IN (0, 1)),
  -- A bot has changed or written what the file holds. Pages that were only taken out of a file are as they were.
  is_altered INTEGER NOT NULL CHECK (is_altered IN (0, 1)),
  state TEXT NOT NULL CHECK (state IN ('staged', 'settled', 'conflict', 'overwritten', 'undone')),
  -- The bytes before, of a file in a workspace. Those of a folder of the owner lie with `kept_files`.
  earlier TEXT,
  undone_by TEXT,
  -- After it nothing is left to undo, and of the row only ids, digests and days stay: `path` is empty then.
  not_after INTEGER NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX doc_edits_by_thread ON doc_edits (thread_id);
CREATE INDEX doc_edits_by_tag ON doc_edits (after_tag);
CREATE INDEX doc_edits_open ON doc_edits (state) WHERE state = 'staged';
CREATE INDEX doc_edits_by_end ON doc_edits (not_after);
