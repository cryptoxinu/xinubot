-- One reference to a document that a bot has read: where it lies, and the bytes it had then. The entries for the search
-- carry its id, so nothing is found of a file whose row is gone.
CREATE TABLE doc_files (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'dfl_*' AND length(id) = 30),
  space TEXT NOT NULL,
  -- The only conversation that may find it: for a file of its workspace, and for whatever a private one has read.
  thread_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('xlsx', 'xlsm', 'csv', 'tsv', 'docx', 'pptx', 'pdf', 'html', 'text')),
  place TEXT NOT NULL,
  name TEXT NOT NULL,
  tag TEXT NOT NULL,
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  -- The bytes that the entries for the search were made of. Null: it has none.
  indexed_tag TEXT,
  created_at INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX doc_files_by_place ON doc_files (space, ifnull(thread_id, ''), place);
CREATE INDEX doc_files_by_tag ON doc_files (tag);
CREATE INDEX doc_files_by_thread ON doc_files (thread_id) WHERE thread_id IS NOT NULL;
