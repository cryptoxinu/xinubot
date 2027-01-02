-- What the owner has had removed of what an earlier assistant and they had said, by where it stands in its source: from
-- which message of a conversation to which. It holds digests and numbers, and outlives the rows, the conversation and the
-- import, so no import brings it back. The line of the ledger says the same, for an older copy of the database.
CREATE TABLE imported_chats_gone (
  tombstone_id TEXT NOT NULL,
  -- The first 24 signs of the key of the conversation (`imported_chats.chat`).
  chat TEXT NOT NULL CHECK (length(chat) = 24),
  from_position INTEGER NOT NULL CHECK (from_position >= 0),
  -- Null: to its end, also of what is said in it later.
  to_position INTEGER CHECK (to_position IS NULL OR to_position >= from_position),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (tombstone_id, chat, from_position)
) STRICT;
CREATE INDEX imported_chats_gone_by_chat ON imported_chats_gone (chat, from_position);
