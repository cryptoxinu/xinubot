-- What code has made of one picture, or of one page of a PDF: the copy that a model may see and the words in it. It says
-- no more than the bytes do, so it is kept once for the same bytes. Whoever reads it needs a reference to them.
CREATE TABLE blob_notes (
  blob TEXT NOT NULL,
  -- 0: the picture itself.
  page INTEGER NOT NULL CHECK (page BETWEEN 0 AND 100000),
  copy_version INTEGER NOT NULL,
  -- The copy for a model, which this row keeps. Null for a page whose words were enough.
  copy TEXT,
  width INTEGER,
  height INTEGER,
  taken_at TEXT,
  -- Of the PDF.
  pages INTEGER,
  -- Without the secrets that stood in it, whose kinds are in `hides`: no model sees such a picture.
  text TEXT NOT NULL,
  hides TEXT NOT NULL CHECK (json_valid(hides)),
  -- Of 100: how sure the reader was, and how much of the picture the words take.
  confidence INTEGER NOT NULL,
  coverage INTEGER NOT NULL,
  -- 0: only the quick reader has answered, so that nothing follows from what is not there, and it is read again.
  careful INTEGER NOT NULL CHECK (careful IN (0, 1)),
  -- The version of the check that `hides` comes from. With another one the words are checked again.
  judged_by TEXT NOT NULL,
  -- Why it can never be read.
  fault TEXT CHECK (fault IN ('invalid_file', 'too_large')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (blob, page, copy_version)
) STRICT;
CREATE INDEX blob_notes_by_copy ON blob_notes (copy) WHERE copy IS NOT NULL;
CREATE INDEX blob_notes_by_check ON blob_notes (judged_by);

-- One picture as one space knows it, with what a model has said of it there. The entry for the search carries its id.
CREATE TABLE picture_refs (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'pic_*' AND length(id) = 30),
  space TEXT NOT NULL,
  -- The only conversation that may find it: a private one.
  thread_id TEXT,
  blob TEXT NOT NULL,
  page INTEGER NOT NULL,
  name TEXT NOT NULL,
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  -- shown: a model saw it with its request. described: another one looked at it. The rest: why no model did.
  state TEXT NOT NULL CHECK (state IN ('new', 'words', 'shown', 'described', 'no_model', 'not_allowed', 'day_limit')),
  description TEXT,
  read_by TEXT,
  -- The run that the description was made for: after a crash it is not paid for again.
  run_id TEXT,
  created_at INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX picture_refs_by_blob ON picture_refs (space, ifnull(thread_id, ''), blob, page);
CREATE INDEX picture_refs_of_blob ON picture_refs (blob);
CREATE INDEX picture_refs_by_thread ON picture_refs (thread_id) WHERE thread_id IS NOT NULL;

-- Each time that a picture went to a model, and each one for which room was taken: what the bound of a day counts, and
-- the line of the usage.
CREATE TABLE picture_reads (
  id INTEGER PRIMARY KEY,
  space TEXT NOT NULL,
  run_id TEXT NOT NULL,
  step_id TEXT,
  -- Empty once nothing in this space knows the picture any more.
  blob TEXT NOT NULL,
  page INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('turn', 'reader', 'look')),
  -- 0 until its request goes out.
  sent INTEGER NOT NULL DEFAULT 0 CHECK (sent IN (0, 1)),
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX picture_reads_by_day ON picture_reads (space, created_at);
CREATE INDEX picture_reads_by_run ON picture_reads (run_id, blob);
