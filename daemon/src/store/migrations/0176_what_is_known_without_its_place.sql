-- How a conversation that is known by where it stood begins: digests of its first messages, without the place, with the
-- key of this installation. A purge writes them down beside its key, so it also stays away when its folder has another
-- name. Null: it is known by its id and its time, or nothing of it is here.
ALTER TABLE import_items ADD COLUMN said_begins TEXT;
-- By what the earlier assistant of an import is known again in its next export: digests of the names of its files, of its
-- longer notes and of its conversations, with the same key, and up to when it reaches. Null: from before this was written
-- down, a preview, a pasted text, or a purged import.
ALTER TABLE imports ADD COLUMN known_by TEXT;
