-- The key at ordinal zero for the same source and opening. Like the key, this
-- keyed digest stays after a purge. Earlier keys may have no known opening.
ALTER TABLE import_items ADD COLUMN said_family TEXT;
CREATE INDEX import_items_by_opening ON import_items (said_family, key) WHERE said_family IS NOT NULL;

-- Local purges know which short names are lookup aliases. Old ledger entries
-- and restores without that evidence still have to allow for a real key.
ALTER TABLE imported_chats_gone ADD COLUMN is_alias INTEGER NOT NULL DEFAULT 0 CHECK (is_alias IN (0, 1));
