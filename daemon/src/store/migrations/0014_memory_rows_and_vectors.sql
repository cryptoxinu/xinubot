-- Memory: numbered rows, what a fact is and who knows it, one index of words over everything that recall finds, vectors,
-- and the guards that hold for raw SQL too. Rules: docs/plan/lanes/L12-memory.md.

DROP INDEX facts_in_force;
DROP TABLE facts_fts;
DROP TABLE chunks_fts;

-- The number of a row is the number of its mirror, so it is a column and not SQLite's own, which may change.
ALTER TABLE facts RENAME TO facts_before;
CREATE TABLE facts (
  n INTEGER PRIMARY KEY NOT NULL,
  id TEXT NOT NULL UNIQUE CHECK (id GLOB 'fct_*' AND length(id) = 30),
  kind TEXT NOT NULL CHECK (kind IN ('fact', 'decision', 'promise', 'preference')),
  scope TEXT NOT NULL,
  space TEXT,
  subject TEXT NOT NULL,
  predicate TEXT NOT NULL,
  value TEXT NOT NULL,
  reason TEXT,
  due TEXT,
  open INTEGER CHECK (open IN (0, 1)),
  valid_from INTEGER NOT NULL,
  valid_to INTEGER,
  superseded_by TEXT,
  origin TEXT NOT NULL CHECK (origin IN ('owner', 'agent', 'untrusted', 'imported', 'system')),
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  sensitivity TEXT NOT NULL CHECK (sensitivity IN ('normal', 'sensitive')),
  known_to TEXT CHECK (json_valid(known_to)),
  known_by TEXT NOT NULL CHECK (known_by IN ('rule', 'owner', 'told_again', 'asked', 'removed')),
  unsure INTEGER NOT NULL CHECK (unsure IN (0, 1)),
  vault_ref TEXT,
  source_msg TEXT,
  confidence REAL NOT NULL,
  search_terms TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  CHECK (space IS NOT NULL OR scope = 'owner'),
  CHECK (scope <> 'owner' OR sensitivity = 'normal'),
  CHECK (known_to IS NULL OR scope = 'space:' || space),
  CHECK ((kind = 'promise') = (open IS NOT NULL))
) STRICT;
INSERT INTO facts (n, id, kind, scope, space, subject, predicate, value, valid_from, valid_to, superseded_by, origin,
    labels, sensitivity, known_by, unsure, source_msg, confidence, search_terms, created_at)
  SELECT rowid, id, 'fact', scope, space, subject, predicate, value, valid_from, valid_to, superseded_by, origin,
    labels, sensitivity, 'rule', 0, source_msg, confidence, search_terms, created_at FROM facts_before;
DROP TABLE facts_before;

ALTER TABLE chunks RENAME TO chunks_before;
CREATE TABLE chunks (
  n INTEGER PRIMARY KEY NOT NULL,
  id TEXT NOT NULL UNIQUE CHECK (id GLOB 'chk_*' AND length(id) = 30),
  kind TEXT NOT NULL CHECK (kind IN ('note', 'journal', 'round', 'document', 'pending')),
  scope TEXT NOT NULL,
  space TEXT,
  path TEXT NOT NULL,
  heading TEXT NOT NULL,
  text TEXT NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('owner', 'agent', 'untrusted', 'imported', 'system')),
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  file_sha TEXT NOT NULL,
  partial INTEGER NOT NULL DEFAULT 0 CHECK (partial IN (0, 1)),
  created_at INTEGER NOT NULL
) STRICT;
INSERT INTO chunks (n, id, kind, scope, space, path, heading, text, origin, labels, file_sha, created_at)
  SELECT rowid, id, 'note', scope, space, path, heading, text, origin, labels, file_sha, created_at FROM chunks_before;
DROP TABLE chunks_before;
CREATE INDEX chunks_by_path ON chunks (path);
CREATE INDEX chunks_readable ON chunks (scope, kind, created_at, path, id);
CREATE INDEX chunks_by_version ON chunks (file_sha) WHERE kind IN ('document', 'pending');

-- The mirror messages_fts has the row ids of messages, so they are taken over as they are.
ALTER TABLE messages RENAME TO messages_before;
CREATE TABLE messages (
  n INTEGER PRIMARY KEY NOT NULL,
  id TEXT NOT NULL UNIQUE CHECK (id GLOB 'msg_*' AND length(id) = 30),
  thread_id TEXT NOT NULL REFERENCES threads,
  role TEXT NOT NULL CHECK (role IN ('owner', 'bot', 'system', 'peer')),
  source TEXT NOT NULL CHECK (source IN ('owner', 'automation', 'bot', 'system')),
  blocks TEXT NOT NULL CHECK (json_valid(blocks)),
  device_id TEXT,
  client_op_id TEXT,
  run_id TEXT,
  origin TEXT NOT NULL CHECK (origin IN ('owner', 'agent', 'untrusted', 'imported', 'system')),
  created_at INTEGER NOT NULL,
  UNIQUE (device_id, client_op_id)
) STRICT;
INSERT INTO messages SELECT rowid, * FROM messages_before;
DROP TABLE messages_before;
CREATE INDEX messages_by_thread ON messages (thread_id, created_at);
CREATE INDEX messages_unread ON messages (thread_id) WHERE run_id IS NULL AND role = 'owner';
CREATE INDEX messages_by_run ON messages (run_id) WHERE run_id IS NOT NULL;
-- As 0011 made it.
CREATE INDEX messages_of_taps ON messages (thread_id, created_at) WHERE role = 'owner' AND source = 'system';
-- As 0010 made it: it went with the table before.
CREATE TRIGGER model_choices_of_message AFTER DELETE ON messages
WHEN OLD.device_id IS NOT NULL AND OLD.client_op_id IS NOT NULL BEGIN
  DELETE FROM model_choices WHERE scope_kind = 'message' AND scope_id = OLD.device_id || ':' || OLD.client_op_id;
  DELETE FROM model_changes WHERE scope_kind = 'message' AND scope_id = OLD.device_id || ':' || OLD.client_op_id;
END;

-- 384 whole numbers for a fact or a chunk. `model`: the number of the pinned
-- file that made them; those of another are never compared.
CREATE TABLE vectors (
  item TEXT NOT NULL,
  model INTEGER NOT NULL,
  -- Empty for a text that the embedder does not take, so that it is not asked again.
  v BLOB NOT NULL CHECK (length(v) = 384 OR length(v) = 0),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (item, model)
) STRICT;

-- One index over facts, chunks and rounds, so that their ranks compare (R-290). The row id is twice the number of the
-- row it mirrors, plus 1 for a chunk.
CREATE VIRTUAL TABLE recall_fts USING fts5 (head, text, tokenize = 'porter unicode61 remove_diacritics 2');
INSERT INTO recall_fts (recall_fts, rank) VALUES ('secure-delete', 1);
-- How often each word stands in the index. It holds nothing of its own.
CREATE VIRTUAL TABLE recall_terms USING fts5vocab (recall_fts, row);
INSERT INTO recall_fts (rowid, head, text)
  SELECT n * 2, subject || ' | ' || replace (predicate, '_', ' ') || ' ' || search_terms, value FROM facts;
INSERT INTO recall_fts (rowid, head, text) SELECT n * 2 + 1, heading, text FROM chunks;

CREATE TRIGGER facts_indexed AFTER INSERT ON facts
BEGIN
  INSERT INTO recall_fts (rowid, head, text) VALUES (
    NEW.n * 2, NEW.subject || ' | ' || replace (NEW.predicate, '_', ' ') || ' ' || NEW.search_terms,
    NEW.value || CASE WHEN NEW.reason IS NULL THEN '' ELSE ' because ' || NEW.reason END);
END;
CREATE TRIGGER facts_reindexed AFTER UPDATE OF search_terms ON facts
BEGIN
  UPDATE recall_fts SET head = NEW.subject || ' | ' || replace (NEW.predicate, '_', ' ') || ' ' || NEW.search_terms
    WHERE rowid = NEW.n * 2;
END;
CREATE TRIGGER facts_unindexed AFTER DELETE ON facts
BEGIN
  DELETE FROM recall_fts WHERE rowid = OLD.n * 2;
  DELETE FROM vectors WHERE item = OLD.id;
END;
CREATE TRIGGER chunks_indexed AFTER INSERT ON chunks
BEGIN INSERT INTO recall_fts (rowid, head, text) VALUES (NEW.n * 2 + 1, NEW.heading, NEW.text); END;
CREATE TRIGGER chunks_unindexed AFTER DELETE ON chunks
BEGIN
  DELETE FROM recall_fts WHERE rowid = OLD.n * 2 + 1;
  DELETE FROM vectors WHERE item = OLD.id;
END;
CREATE TRIGGER chunks_fixed BEFORE UPDATE ON chunks WHEN NEW.text <> OLD.text OR NEW.heading <> OLD.heading
BEGIN SELECT RAISE (ABORT, 'a changed chunk is another chunk'); END;

-- Guards. A fact is in force while valid_to is empty.
CREATE UNIQUE INDEX facts_in_force ON facts (scope, subject COLLATE NOCASE, predicate COLLATE NOCASE)
  WHERE valid_to IS NULL;
CREATE INDEX facts_by_subject ON facts (subject COLLATE NOCASE, predicate COLLATE NOCASE);
CREATE INDEX facts_by_source ON facts (source_msg);
CREATE INDEX facts_by_kind ON facts (space, predicate COLLATE NOCASE) WHERE valid_to IS NULL;
CREATE INDEX facts_sensitive ON facts (space, predicate) WHERE sensitivity = 'sensitive';
-- All that decides who may read a fact, so that the list of those is read from here and not from the rows.
CREATE INDEX facts_readable ON facts (scope, known_to, known_by, kind, open, sensitivity, predicate, id)
  WHERE valid_to IS NULL;

CREATE TRIGGER facts_no_shadow_insert BEFORE INSERT ON facts WHEN NEW.valid_to IS NULL AND NEW.origin <> 'owner'
  AND EXISTS (SELECT 1 FROM facts f WHERE f.origin = 'owner' AND f.valid_to IS NULL
    AND f.subject = NEW.subject COLLATE NOCASE AND f.predicate = NEW.predicate COLLATE NOCASE
    AND (f.scope = 'owner' OR f.space IS NEW.space OR NEW.scope = 'owner'))
BEGIN SELECT RAISE (ABORT, 'a fact of the owner is in force'); END;
CREATE TRIGGER facts_no_shadow_update BEFORE UPDATE OF valid_to ON facts
  WHEN NEW.valid_to IS NULL AND NEW.origin <> 'owner'
  AND EXISTS (SELECT 1 FROM facts f WHERE f.origin = 'owner' AND f.valid_to IS NULL AND f.n <> NEW.n
    AND f.subject = NEW.subject COLLATE NOCASE AND f.predicate = NEW.predicate COLLATE NOCASE
    AND (f.scope = 'owner' OR f.space IS NEW.space OR NEW.scope = 'owner'))
BEGIN SELECT RAISE (ABORT, 'a fact of the owner is in force'); END;
-- One of the owner's takes the place of another of the same subject and kind: a new value under its key, or one medicine
-- in the place of the other. A fact of every space can also become one of a single space, when the owner says who alone
-- shall know it.
CREATE TRIGGER facts_owner_closes BEFORE UPDATE OF valid_to, superseded_by ON facts
  WHEN OLD.origin = 'owner' AND OLD.valid_to IS NULL AND NEW.valid_to IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM facts f WHERE f.id = NEW.superseded_by AND f.n <> OLD.n AND f.origin = 'owner'
    AND f.subject = OLD.subject COLLATE NOCASE
    AND (f.scope = OLD.scope
      OR (OLD.scope = 'owner' AND f.scope GLOB 'space:*' AND f.known_by = 'owner' AND f.known_to IS NOT NULL))
    AND lower(substr(f.predicate, 1, instr(f.predicate || '/', '/') - 1))
      = lower(substr(OLD.predicate, 1, instr(OLD.predicate || '/', '/') - 1)))
BEGIN SELECT RAISE (ABORT, 'only the owner replaces a fact of the owner'); END;
CREATE TRIGGER facts_history_fixed BEFORE UPDATE OF valid_to, superseded_by ON facts
  WHEN OLD.superseded_by IS NOT NULL AND (NEW.valid_to IS NOT OLD.valid_to OR NEW.superseded_by IS NOT OLD.superseded_by)
BEGIN SELECT RAISE (ABORT, 'what was replaced stays as it was'); END;
CREATE TRIGGER facts_fixed BEFORE UPDATE OF n, id, kind, scope, space, subject, predicate, value, reason, due,
    valid_from, origin, labels, sensitivity, unsure, vault_ref, source_msg, created_at ON facts
BEGIN SELECT RAISE (ABORT, 'a fact is replaced and never changed'); END;
-- An update that names rowid names no column.
CREATE TRIGGER facts_number_fixed BEFORE UPDATE ON facts WHEN NEW.n <> OLD.n
BEGIN SELECT RAISE (ABORT, 'a fact is replaced and never changed'); END;
-- Who knows a fact changes only with the audit row that says so, written just before in the same transaction.
CREATE TRIGGER facts_audience BEFORE UPDATE OF known_to, known_by ON facts
  WHEN NOT EXISTS (SELECT 1 FROM memory_audit a
    WHERE a.rowid = (SELECT max (rowid) FROM memory_audit WHERE op = 'audience')
    AND json_extract (a.after, '$.' || OLD.id || '.by') = NEW.known_by
    AND json_extract (a.after, '$.' || OLD.id || '.knownTo') IS NEW.known_to)
BEGIN SELECT RAISE (ABORT, 'only audience says who knows a fact'); END;
CREATE TRIGGER facts_no_delete BEFORE DELETE ON facts
  WHEN NOT EXISTS (SELECT 1 FROM tombstones t, json_each (t.match, '$.refs') r
    WHERE t.mode = 'purge' AND r.value = OLD.id)
BEGIN SELECT RAISE (ABORT, 'a fact goes only with a purge that names it'); END;

CREATE INDEX memory_audit_by_op ON memory_audit (op, target);

-- Messages of the owner that are still to be read (`read` 0), or read once and named by no row (1). So that no question
-- about what is left has to look through all that was ever said.
CREATE TABLE memory_due (
  message_id TEXT PRIMARY KEY NOT NULL,
  thread_id TEXT NOT NULL,
  read INTEGER NOT NULL DEFAULT 0 CHECK (read IN (0, 1)),
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX memory_due_by_thread ON memory_due (thread_id, read);
CREATE INDEX memory_due_by_age ON memory_due (read, created_at);
INSERT INTO memory_due (message_id, thread_id, created_at)
  SELECT m.id, m.thread_id, m.created_at FROM messages m JOIN threads t ON t.id = m.thread_id
  WHERE m.role = 'owner' AND t.private_to IS NULL
    AND NOT EXISTS (SELECT 1 FROM runs r WHERE r.id = m.run_id AND r.handled_by IS NOT NULL);
CREATE TRIGGER messages_due AFTER INSERT ON messages
  WHEN NEW.role = 'owner' AND EXISTS (SELECT 1 FROM threads t WHERE t.id = NEW.thread_id AND t.private_to IS NULL)
BEGIN INSERT INTO memory_due (message_id, thread_id, created_at) VALUES (NEW.id, NEW.thread_id, NEW.created_at); END;
CREATE TRIGGER messages_not_due AFTER DELETE ON messages
BEGIN DELETE FROM memory_due WHERE message_id = OLD.id; END;
-- A message that says something else from here on, as "Save this" gives its words to the vault: what was made of them by
-- code goes with them. A round is made again from what the message says now.
CREATE TRIGGER messages_reworded AFTER UPDATE OF blocks ON messages WHEN NEW.blocks <> OLD.blocks AND OLD.run_id IS NOT NULL
BEGIN
  DELETE FROM chunks WHERE kind = 'round' AND file_sha = OLD.run_id;
  UPDATE recall_log SET query = '' WHERE run_id = OLD.run_id;
END;
-- "Switch to the other model", answered by code: a command that is done, and nothing to remember.
CREATE TRIGGER messages_handled AFTER UPDATE OF handled_by ON runs WHEN NEW.handled_by IS NOT NULL
BEGIN DELETE FROM memory_due WHERE message_id IN (SELECT id FROM messages WHERE run_id = NEW.id); END;
