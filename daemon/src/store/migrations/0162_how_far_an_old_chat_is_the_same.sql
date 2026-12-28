-- What of an old conversation has been read into this database: its first messages up to this many, and a digest of them
-- as the file had them, with the key of this installation. The rows alone cannot say it, as values were taken out of
-- them. An export in which something else stands at the same places is not the same conversation gone on, so nothing of
-- it is put behind what is here. Null: from before this was written down, or nothing of the conversation is here.
ALTER TABLE import_items ADD COLUMN said_count INTEGER;
ALTER TABLE import_items ADD COLUMN said_digest TEXT;
