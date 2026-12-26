-- One job on files of the owner (L50): what was asked, what the checks said, and the files that were given out. The row is
-- there before any work is done, so after a stop of the daemon it says what is known of the job.
CREATE TABLE file_jobs (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'fjb_*' AND length(id) = 30),
  thread_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  bot TEXT NOT NULL,
  space TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('pdf.pages', 'pdf.ocr', 'pdf.to_images', 'pdf.compare')),
  route TEXT NOT NULL CHECK (route IN ('library', 'owner')),
  state TEXT NOT NULL CHECK (state IN
    ('queued', 'running', 'review', 'stopping', 'done', 'declined', 'failed', 'cancelled', 'unknown')),
  draft INTEGER NOT NULL CHECK (draft IN (0, 1)),
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  -- The options, the inputs in their order with their digests, and where the result is to go.
  args TEXT NOT NULL CHECK (json_valid(args)),
  -- Each check with its answer: passed, failed, or could not run.
  checks TEXT NOT NULL CHECK (json_valid(checks)),
  -- Empty unless every check has passed. Each file has its card once it is made, and it is made once.
  outputs TEXT NOT NULL CHECK (json_valid(outputs)),
  -- Why there is no result, in words for the bot.
  fault TEXT CHECK (fault IS NULL OR json_valid(fault)),
  -- The checked files are being given out. A job that a crash found so may have been carried out.
  is_giving INTEGER NOT NULL CHECK (is_giving IN (0, 1)),
  ended_at INTEGER,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX file_jobs_by_thread ON file_jobs (thread_id);
CREATE INDEX file_jobs_by_run ON file_jobs (run_id);
CREATE INDEX file_jobs_open ON file_jobs (state) WHERE ended_at IS NULL;
