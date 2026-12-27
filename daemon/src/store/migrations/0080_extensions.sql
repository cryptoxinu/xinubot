-- The plug-ins that the owner has imported, one row for each version whose copy lies in `extensions/<id>/<digest>/` (L28b).
-- Only ids, digests and the names of skills. What a plug-in says of itself stands in the report of its import.
CREATE TABLE extensions (
  id TEXT NOT NULL,
  digest TEXT NOT NULL,
  -- `files_changed`: its files are not those that the owner signed, so nothing of it is used.
  state TEXT NOT NULL CHECK (state IN ('offered', 'installed', 'previous', 'files_changed')),
  import_id TEXT NOT NULL,
  -- The digest of each skill by its name.
  skills TEXT NOT NULL CHECK (json_valid(skills)),
  changed_at INTEGER,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (id, digest)
) STRICT;
CREATE UNIQUE INDEX extensions_current ON extensions (id) WHERE state IN ('installed', 'files_changed');
CREATE UNIQUE INDEX extensions_previous ON extensions (id) WHERE state = 'previous';
CREATE INDEX extensions_by_import ON extensions (import_id);
-- A purge of the import takes the plug-in with it: from then on nothing of it is used, and its files are deleted next.
CREATE TRIGGER extensions_of_purged_import AFTER UPDATE OF report ON imports
WHEN NEW.kind = 'extension' AND NEW.report = '{}' AND OLD.report <> '{}' BEGIN
  DELETE FROM extensions WHERE import_id = OLD.id;
END;
