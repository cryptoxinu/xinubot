-- What a conversation knows of a file that no message and no card of it shows: the whole of a long text, a picture that a
-- tool has brought. The row in `blobs` is about the bytes, which others can have as well, so it answers no such question.
CREATE TABLE file_records (
  sha256 TEXT NOT NULL,
  -- The step or the session that keeps the file and names it.
  holder TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('owner', 'agent', 'untrusted', 'imported', 'system')),
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (sha256, holder)
) STRICT;
CREATE INDEX file_records_by_holder ON file_records (holder);

-- A record goes with what keeps the file, whoever takes that away.
CREATE TRIGGER file_records_of_step AFTER DELETE ON steps BEGIN
  DELETE FROM file_records WHERE holder = OLD.id;
END;
CREATE TRIGGER file_records_of_purged_step AFTER UPDATE OF result_blob ON steps
WHEN NEW.result_blob GLOB 'purged:*' BEGIN
  DELETE FROM file_records WHERE holder = NEW.id;
END;
CREATE TRIGGER file_records_of_session AFTER DELETE ON sessions BEGIN
  DELETE FROM file_records WHERE holder = OLD.id;
END;
CREATE TRIGGER file_records_of_purged_session AFTER UPDATE OF observation_blob ON sessions
WHEN NEW.observation_blob GLOB 'purged:*' BEGIN
  DELETE FROM file_records WHERE holder = NEW.id;
END;
