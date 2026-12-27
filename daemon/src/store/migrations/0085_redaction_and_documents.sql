-- Blacking out, drafts and the hand-off (L50b): three kinds of jobs on files, and the cards on which the owner confirms the
-- places and takes over a file. Documents that a bot composes (L51a): the document, its versions and its card.
-- Names: docs/plan/07-contracts.md, sections 2, 13.10 and 13.11.

CREATE TABLE file_jobs_next (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'fjb_*' AND length(id) = 30),
  thread_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  bot TEXT NOT NULL,
  space TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN (
    'pdf.pages', 'pdf.ocr', 'pdf.to_images', 'pdf.compare', 'pdf.redact', 'pdf.to_word', 'pdf.to_workbook')),
  route TEXT NOT NULL CHECK (route IN ('library', 'owner')),
  state TEXT NOT NULL CHECK (state IN ('queued', 'running', 'review', 'stopping', 'done', 'declined', 'failed', 'cancelled', 'unknown')),
  draft INTEGER NOT NULL CHECK (draft IN (0, 1)),
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  -- The options, the inputs in their order with their digests, and where the result is to go.
  args TEXT NOT NULL CHECK (json_valid(args)),
  -- Each check with its answer: passed, failed, or could not run.
  checks TEXT NOT NULL CHECK (json_valid(checks)),
  -- Empty unless every check has passed. Each file has its card once it is made, and it is made once. While a job waits for
  -- the owner, what it waits for stands here too.
  outputs TEXT NOT NULL CHECK (json_valid(outputs)),
  -- Why there is no result, in words for the bot.
  fault TEXT CHECK (fault IS NULL OR json_valid(fault)),
  -- The checked files are being given out. A job that a crash found so may have been carried out.
  is_giving INTEGER NOT NULL CHECK (is_giving IN (0, 1)),
  ended_at INTEGER,
  created_at INTEGER NOT NULL
) STRICT;
INSERT INTO file_jobs_next (rowid, id, thread_id, run_id, bot, space, kind, route, state, draft, labels, args, checks,
  outputs, fault, is_giving, ended_at, created_at)
SELECT rowid, id, thread_id, run_id, bot, space, kind, route, state, draft, labels, args, checks, outputs, fault, is_giving,
  ended_at, created_at
FROM file_jobs ORDER BY rowid;
DROP TABLE file_jobs;
ALTER TABLE file_jobs_next RENAME TO file_jobs;
CREATE INDEX file_jobs_by_thread ON file_jobs (thread_id);
CREATE INDEX file_jobs_by_run ON file_jobs (run_id);
CREATE INDEX file_jobs_open ON file_jobs (state) WHERE ended_at IS NULL;

CREATE TABLE cards_next (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'crd_*' AND length(id) = 30),
  thread_id TEXT NOT NULL REFERENCES threads,
  run_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN (
    'text', 'question', 'draft', 'approval', 'file', 'progress', 'table', 'trip', 'digest', 'challenge',
    'sign_in', 'proposal', 'grant_renewal', 'notice', 'model_picker', 'view', 'house', 'mandate', 'reminder',
    'files', 'errand', 'screen_help', 'redact_review', 'file_handoff', 'document')),
  state TEXT NOT NULL CHECK (state IN ('open', 'resolved', 'expired', 'superseded', 'dismissed', 'lost')),
  body TEXT NOT NULL CHECK (json_valid(body)),
  created_by TEXT NOT NULL CHECK (created_by IN ('bot', 'engine')),
  action_id TEXT,
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  -- The body in words, made by code, for an app that does not know the kind yet.
  fallback TEXT,
  resolved_by TEXT,
  resolved_at INTEGER,
  created_at INTEGER NOT NULL
) STRICT;
INSERT INTO cards_next (rowid, id, thread_id, run_id, kind, state, body, created_by, action_id, labels, fallback,
  resolved_by, resolved_at, created_at)
SELECT rowid, id, thread_id, run_id, kind, state, body, created_by, action_id, labels, fallback, resolved_by,
  resolved_at, created_at
FROM cards ORDER BY rowid;
DROP TABLE cards;
ALTER TABLE cards_next RENAME TO cards;
CREATE INDEX cards_by_thread ON cards (thread_id);
CREATE INDEX cards_open ON cards (state) WHERE state = 'open';
CREATE INDEX cards_by_action ON cards (action_id) WHERE action_id IS NOT NULL;
CREATE INDEX cards_by_kind ON cards (kind, created_at);
CREATE INDEX cards_by_run ON cards (run_id) WHERE run_id IS NOT NULL;
CREATE INDEX cards_by_file ON cards (json_extract(body, '$.blob')) WHERE kind = 'file';
CREATE INDEX cards_by_answer ON cards (resolved_by) WHERE resolved_by IS NOT NULL;
-- As 0011 has it: a trigger goes with its table.
CREATE TRIGGER views_of_card AFTER DELETE ON cards BEGIN
  DELETE FROM views WHERE card_id = OLD.id AND kept_at IS NULL;
END;

-- A document that a bot composes. Its template is pinned as the owner had confirmed it, and its look by digest.
CREATE TABLE documents (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'doc_*' AND length(id) = 30),
  thread_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  bot TEXT NOT NULL,
  space TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('letter', 'report', 'one_pager', 'contract')),
  title TEXT NOT NULL,
  template TEXT,
  template_digest TEXT,
  template_body TEXT CHECK (template_body IS NULL OR json_valid(template_body)),
  style_digest TEXT NOT NULL,
  -- The version that a change starts from. 0: nothing was written yet.
  current INTEGER NOT NULL CHECK (current >= 0),
  state TEXT NOT NULL CHECK (state IN ('draft', 'finished', 'delivered')),
  -- Over all builds, in rounds and in millionths of a dollar.
  rounds INTEGER NOT NULL CHECK (rounds >= 0),
  spent INTEGER NOT NULL CHECK (spent >= 0),
  created_at INTEGER NOT NULL,
  CHECK ((template IS NULL) = (template_digest IS NULL) AND (template IS NULL) = (template_body IS NULL))
) STRICT;
CREATE INDEX documents_by_thread ON documents (thread_id);

-- A version is written once with all that its checks said, and never changed.
CREATE TABLE doc_versions (
  doc_id TEXT NOT NULL REFERENCES documents ON DELETE CASCADE,
  n INTEGER NOT NULL CHECK (n >= 1),
  parent INTEGER,
  -- The run that made it, or `owner`.
  made_by TEXT NOT NULL,
  -- The file that was built. Null: none was.
  sha256 TEXT CHECK (sha256 IS NULL OR length(sha256) = 64),
  -- Every check has passed.
  finished INTEGER NOT NULL CHECK (finished IN (0, 1) AND (finished = 0 OR sha256 IS NOT NULL)),
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  tree TEXT NOT NULL CHECK (json_valid(tree)),
  -- Each with its value, its source and the revision of that.
  fields TEXT NOT NULL CHECK (json_valid(fields)),
  findings TEXT NOT NULL CHECK (json_valid(findings)),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (doc_id, n)
) STRICT;
CREATE TRIGGER doc_versions_stand BEFORE UPDATE ON doc_versions
WHEN NEW.n IS NOT OLD.n OR NEW.sha256 IS NOT OLD.sha256 OR NEW.finished IS NOT OLD.finished
BEGIN SELECT RAISE(ABORT, 'a version of a document is never changed'); END;
