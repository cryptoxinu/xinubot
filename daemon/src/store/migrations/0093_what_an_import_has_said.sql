-- What an import has said so far, one row for each of its writes, so that a long one writes no word of it twice. They go
-- once its report is written. `report`: `items` of it, and the files of which more follows (`open`) or no more (`closed`).
CREATE TABLE import_parts (
  n INTEGER NOT NULL PRIMARY KEY,
  import_id TEXT NOT NULL,
  report TEXT NOT NULL CHECK (json_valid(report)),
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX import_parts_by_import ON import_parts (import_id);

-- The digest of the archive that was handed over, so that a purge finds it. It holds no reference: no backup has the file,
-- and it is gone after a day at most, as any upload that nobody uses.
ALTER TABLE imports ADD COLUMN archive TEXT;
