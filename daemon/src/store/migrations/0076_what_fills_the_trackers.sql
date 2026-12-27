-- When somebody last wrote to the owner or sat in a meeting with them (L93, rule 20): so that a person whom the owner
-- names later has the day at once, with no model and no look at a service. The newest time of each kind stays, by account, so
-- that it goes with what that account brought.
CREATE TABLE contact_times (
  -- No number twice: what a purge has taken by its number is not taken for another one later.
  n INTEGER PRIMARY KEY AUTOINCREMENT,
  space TEXT NOT NULL,
  -- As `contacts_sent.handle` has it: only so is it found when that person is forgotten.
  address TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('mail', 'event')),
  account_id TEXT NOT NULL,
  -- The mail or the event, as evidence names it.
  ref TEXT NOT NULL,
  at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (space, address, kind, account_id)
) STRICT;

-- The mails and meetings of a tracker that fills itself (L93, rule 19): those that wait to be read, and those that were, so
-- that none is lost with a run that fails and none is read or paid for twice.
CREATE TABLE extracted_items (
  n INTEGER PRIMARY KEY AUTOINCREMENT,
  space TEXT NOT NULL,
  extractor TEXT NOT NULL,
  ref TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('mail', 'event')),
  -- A digest of what stood there: the same mail that comes once more has another id. Empty while it waits.
  content TEXT NOT NULL,
  -- Normalized addresses only while open, so forgetting a person cancels even their older queued items.
  pending_handles TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(pending_handles)),
  account_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  -- failed: no answer of a model could be used, or no run has come to it.
  state TEXT NOT NULL CHECK (state IN ('open', 'done', 'nothing', 'failed')),
  -- How many runs were given it, and when and by which firing the last one was.
  tries INTEGER NOT NULL DEFAULT 0,
  listed_at INTEGER,
  listed_by TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (space, extractor, ref)
) STRICT;
CREATE INDEX extracted_items_by_content ON extracted_items (space, extractor, content);
