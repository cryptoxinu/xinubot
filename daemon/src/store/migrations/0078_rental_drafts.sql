-- A booking can be read while its review drafts still wait. Only row ids, landing keys and request digests.
ALTER TABLE extracted_items ADD COLUMN pending_desks TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(pending_desks));
