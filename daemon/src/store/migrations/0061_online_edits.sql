-- Of an edit of a sheet that exists at a service alone: which file of which account, when it went out, and what each cell
-- held before and after, by what a later look finds it. `path` then names the file and lies on no disk, and `after_tag` is
-- the digest of what was asked. Null: the edit of a file.
ALTER TABLE doc_edits ADD COLUMN online TEXT CHECK (online IS NULL OR json_valid(online));
