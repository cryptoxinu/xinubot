-- Documents that are filled into a file of the owner, decks, and the signed file that the owner gives back (L51b). The
-- form that a document was begun with is pinned by its digest, and its bytes stay in the store as long as the document
-- does. The versions are made anew first, so that none goes with the table that they point to.
-- Names: docs/plan/07-contracts.md, section 13.11.

CREATE TABLE documents_next (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'doc_*' AND length(id) = 30),
  thread_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  bot TEXT NOT NULL,
  space TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('letter', 'report', 'one_pager', 'contract', 'deck', 'form')),
  title TEXT NOT NULL,
  template TEXT,
  template_digest TEXT,
  template_body TEXT CHECK (template_body IS NULL OR json_valid(template_body)),
  -- The file of the owner that it is filled into, and what of it is filled in: its name, its format and its places.
  form_sha TEXT CHECK (form_sha IS NULL OR length(form_sha) = 64),
  form_body TEXT CHECK (form_body IS NULL OR json_valid(form_body)),
  style_digest TEXT NOT NULL,
  -- The version that a change starts from. 0: nothing was written yet.
  current INTEGER NOT NULL CHECK (current >= 0),
  state TEXT NOT NULL CHECK (state IN ('draft', 'finished', 'delivered')),
  -- The version that was given out last. What the owner gives back is held against it.
  given_out INTEGER CHECK (given_out IS NULL OR given_out >= 1),
  -- Over all builds, in rounds and in millionths of a dollar.
  rounds INTEGER NOT NULL CHECK (rounds >= 0),
  spent INTEGER NOT NULL CHECK (spent >= 0),
  created_at INTEGER NOT NULL,
  CHECK ((template IS NULL) = (template_digest IS NULL) AND (template IS NULL) = (template_body IS NULL)),
  CHECK ((form_sha IS NULL) = (form_body IS NULL) AND (form_sha IS NULL OR template IS NULL))
) STRICT;
INSERT INTO documents_next (rowid, id, thread_id, run_id, bot, space, kind, title, template, template_digest,
  template_body, style_digest, current, state, given_out, rounds, spent, created_at)
SELECT rowid, id, thread_id, run_id, bot, space, kind, title, template, template_digest, template_body, style_digest,
  current, state, iif(state = 'delivered' AND current > 0, current, NULL), rounds, spent, created_at
FROM documents ORDER BY rowid;

CREATE TABLE doc_versions_next (
  doc_id TEXT NOT NULL REFERENCES documents_next ON DELETE CASCADE,
  n INTEGER NOT NULL CHECK (n >= 1),
  parent INTEGER,
  -- The run that made it, or `owner`.
  made_by TEXT NOT NULL,
  -- The file that was built. Null: none was.
  sha256 TEXT CHECK (sha256 IS NULL OR length(sha256) = 64),
  format TEXT NOT NULL CHECK (format IN ('pdf', 'docx', 'pptx')),
  -- Every check has passed. Of a file that the owner gave back: nothing else in it was changed.
  finished INTEGER NOT NULL CHECK (finished IN (0, 1) AND (finished = 0 OR sha256 IS NOT NULL)),
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  tree TEXT NOT NULL CHECK (json_valid(tree)),
  -- Each with its value, its source and the revision of that.
  fields TEXT NOT NULL CHECK (json_valid(fields)),
  findings TEXT NOT NULL CHECK (json_valid(findings)),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (doc_id, n)
) STRICT;
INSERT INTO doc_versions_next (rowid, doc_id, n, parent, made_by, sha256, format, finished, labels, tree, fields,
  findings, created_at)
SELECT rowid, doc_id, n, parent, made_by, sha256, 'pdf', finished, labels, tree, fields, findings, created_at
FROM doc_versions ORDER BY rowid;

DROP TABLE doc_versions;
DROP TABLE documents;
ALTER TABLE documents_next RENAME TO documents;
ALTER TABLE doc_versions_next RENAME TO doc_versions;
CREATE INDEX documents_by_thread ON documents (thread_id);
CREATE TRIGGER doc_versions_stand BEFORE UPDATE ON doc_versions
WHEN NEW.n IS NOT OLD.n OR NEW.sha256 IS NOT OLD.sha256 OR NEW.finished IS NOT OLD.finished
  OR NEW.made_by IS NOT OLD.made_by OR NEW.format IS NOT OLD.format
BEGIN SELECT RAISE(ABORT, 'a version of a document is never changed'); END;
