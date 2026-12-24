-- The vault (L80). A value lies in an envelope that only the helper or the owner's device opens; every other column is
-- what a list may show.

CREATE TABLE vault_items (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'itm_*'),
  space TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('login', 'card', 'identity', 'bank', 'wifi', 'code', 'licence', 'key', 'recovery',
    'note', 'address', 'membership')),
  title TEXT NOT NULL,
  -- A name that the owner gave is no model's to change.
  title_by TEXT NOT NULL DEFAULT 'code' CHECK (title_by IN ('code', 'model', 'owner')),
  person TEXT,
  places TEXT NOT NULL CHECK (json_valid(places)),
  bots TEXT NOT NULL CHECK (json_valid(bots)),
  hint TEXT NOT NULL CHECK (json_valid(hint)),
  plain TEXT NOT NULL CHECK (json_valid(plain)),
  -- The version in force. A pending one has a higher number.
  version INTEGER NOT NULL CHECK (version > 0),
  -- Without a valid signature the choice counts as `ask` (R-265).
  choice TEXT NOT NULL CHECK (choice IN ('always', 'ask', 'never')),
  choice_body TEXT,
  choice_key_id TEXT,
  choice_signature TEXT,
  card_limit TEXT CHECK (json_valid(card_limit)),
  state TEXT NOT NULL CHECK (state IN ('in_force', 'provisional', 'pending_same', 'removed')),
  origin TEXT NOT NULL CHECK (origin IN ('owner', 'sheet', 'import', 'scan', 'received', 'caught')),
  seen_by TEXT CHECK (json_valid(seen_by)),
  readable TEXT CHECK (json_valid(readable)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX vault_items_by_kind ON vault_items (space, kind) WHERE state <> 'removed';

CREATE TABLE vault_versions (
  item_id TEXT NOT NULL REFERENCES vault_items (id),
  version INTEGER NOT NULL CHECK (version > 0),
  envelope TEXT NOT NULL CHECK (json_valid(envelope)),
  host_wrap TEXT CHECK (json_valid(host_wrap)),
  blob TEXT,
  fields TEXT NOT NULL CHECK (json_valid(fields)),
  -- What the item showed while this version was in force.
  hint TEXT NOT NULL CHECK (json_valid(hint)),
  plain TEXT NOT NULL CHECK (json_valid(plain)),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (item_id, version)
) STRICT;

-- What the owner said, for each place an item was taken from, sealed under the key of the version it names.
CREATE TABLE vault_takes (
  -- The message or the card.
  source TEXT NOT NULL,
  item_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  how TEXT NOT NULL CHECK (how IN ('new', 'version', 'same', 'pending')),
  said TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (source, item_id),
  FOREIGN KEY (item_id, version) REFERENCES vault_versions (item_id, version) ON DELETE CASCADE
) STRICT;
CREATE INDEX vault_takes_by_item ON vault_takes (item_id, version);

-- The messages and cards with a text that the owner put back, which the redactor leaves alone from then on.
CREATE TABLE vault_kept (
  source TEXT PRIMARY KEY NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

-- Where in `home/` an item stands. A file has no ranges, so its stand-in is a text that no other item has in that file.
CREATE TABLE vault_files (
  -- The card that told of it, or an id of its own when there was no chat for one.
  source TEXT NOT NULL,
  item_id TEXT NOT NULL,
  path TEXT NOT NULL,
  stand_in TEXT NOT NULL,
  -- The sentences with the words that the owner put back, which the redactor leaves alone from then on.
  kept TEXT CHECK (json_valid(kept)),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (source, item_id)
) STRICT;
CREATE INDEX vault_files_by_item ON vault_files (item_id);
CREATE INDEX vault_files_by_path ON vault_files (path);
