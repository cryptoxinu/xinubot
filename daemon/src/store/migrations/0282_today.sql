CREATE TABLE finds_next (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'fnd_*' AND length(id) = 30),
  space TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN (
    'promise', 'waits_for_you', 'no_answer', 'bill', 'renewal', 'delivery', 'birthday', 'expiry', 'conflict', 'meeting', 'change', 'repeat', 'prepare', 'travel')),
  -- Digests: the thing itself, and those alike.
  subject TEXT NOT NULL,
  class TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('found', 'told', 'yes', 'closed', 'ended', 'not_right', 'dismissed')),
  -- The stage at which it was told last, and what it was worth then.
  stage TEXT NOT NULL CHECK (stage IN ('found', 'soon', 'due')),
  worth INTEGER NOT NULL,
  title TEXT NOT NULL,
  why TEXT NOT NULL,
  quote TEXT,
  fields TEXT NOT NULL CHECK (json_valid(fields)),
  evidence TEXT NOT NULL CHECK (json_valid(evidence)),
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  prepared TEXT NOT NULL CHECK (json_valid(prepared)),
  account_id TEXT,
  clock INTEGER,
  shows_at INTEGER NOT NULL,
  ends_at INTEGER NOT NULL,
  card_id TEXT,
  told_at INTEGER,
  over_at INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE (space, subject)
) STRICT;
INSERT INTO finds_next SELECT * FROM finds;
CREATE TEMP TABLE kept_history AS SELECT * FROM find_history;
DELETE FROM find_history;
DROP TABLE finds;
ALTER TABLE finds_next RENAME TO finds;
INSERT INTO find_history SELECT * FROM kept_history;
DROP TABLE kept_history;
CREATE INDEX finds_open ON finds (space, kind, shows_at) WHERE state IN ('found', 'told', 'yes');
CREATE INDEX finds_by_class ON finds (space, class, created_at);
CREATE INDEX finds_by_card ON finds (card_id) WHERE card_id IS NOT NULL;
