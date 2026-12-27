-- What an import of an earlier assistant has asked for already, so that a second one asks for nothing twice. `key` is a
-- digest with the key of this installation, over where a text stood, what it said and what it would become.
CREATE TABLE import_items (
  key TEXT NOT NULL PRIMARY KEY,
  import_id TEXT NOT NULL,
  -- Null for a conversation, which is kept and not proposed. Its key stays when the conversation is purged.
  proposal_id TEXT,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX import_items_by_import ON import_items (import_id);

-- What was said to an earlier assistant and by it (R-518): history to search, and never something that a bot knows.
CREATE TABLE imported_chats (
  id TEXT NOT NULL PRIMARY KEY,
  -- The key of the conversation in `import_items`.
  chat TEXT NOT NULL,
  space TEXT NOT NULL,
  import_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  speaker TEXT NOT NULL CHECK (speaker IN ('owner', 'assistant')),
  said_at INTEGER,
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (chat, position)
) STRICT;
CREATE INDEX imported_chats_by_import ON imported_chats (import_id);

-- A note checks its path and descendants before proposing a name. Keep the large proposal bodies out of that lookup.
CREATE INDEX proposals_open_target ON proposals (target, id) WHERE state = 'open';
