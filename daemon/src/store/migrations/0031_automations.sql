-- Automations that run (L19a). Names and columns: docs/plan/07-contracts.md, section 2.

-- 0003 made the table before anything ran. No lane has written a row, so its check is widened by making it anew.
CREATE TABLE automations_next (
  bot TEXT NOT NULL,
  slug TEXT NOT NULL,
  file_sha TEXT NOT NULL,
  version INTEGER NOT NULL,
  approved_version INTEGER,
  approved_digest TEXT,
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  priority TEXT NOT NULL CHECK (priority IN ('low', 'normal', 'high')),
  provenance TEXT NOT NULL CHECK (provenance IN ('user', 'bot', 'template', 'imported', 'system')),
  unread_count INTEGER NOT NULL,
  failure_count INTEGER NOT NULL,
  budget_hits INTEGER NOT NULL,
  holds TEXT NOT NULL CHECK (json_valid(holds)),
  next_due_at INTEGER,
  -- The key of that firing. With fixed hours it holds the time on the clock, which goes with its owner.
  next_key TEXT,
  -- The zone in which it was worked out.
  zone TEXT,
  mandate_id TEXT,
  -- Why this version may run: free, full access, a mandate or a signature.
  authority TEXT CHECK (authority IS NULL OR json_valid(authority)),
  -- Each fixed address of the version, with the source that it was given by.
  addresses TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(addresses)),
  -- Of the run that proposed it.
  labels TEXT NOT NULL DEFAULT '{"spaces":[],"private":false,"untrusted":false,"privateSources":[]}'
    CHECK (json_valid(labels)),
  -- Where its runs are, and where it was asked for.
  thread_id TEXT,
  origin_thread TEXT,
  space TEXT NOT NULL,
  per_run_micro INTEGER NOT NULL,
  per_day_micro INTEGER NOT NULL,
  -- Results delivered, for stopAfterResults.
  results INTEGER NOT NULL DEFAULT 0,
  -- The digest of which the owner was told that it is not the approved one.
  told_digest TEXT,
  -- An offer to turn it into code that was put away: none before this.
  offer_after INTEGER,
  -- Its bot switched it off, so its bot may switch it on again.
  off_by_bot INTEGER NOT NULL DEFAULT 0 CHECK (off_by_bot IN (0, 1)),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (bot, slug)
) STRICT;
INSERT INTO automations_next (bot, slug, file_sha, version, approved_version, approved_digest, enabled, priority,
  provenance, unread_count, failure_count, budget_hits, holds, next_due_at, mandate_id, space, per_run_micro,
  per_day_micro, created_at)
SELECT bot, slug, file_sha, version, approved_version, approved_digest, enabled, priority, provenance, unread_count,
  failure_count, budget_hits, holds, next_due_at, mandate_id, 'personal', 0, 0, created_at
FROM automations ORDER BY rowid;
DROP TABLE automations;
ALTER TABLE automations_next RENAME TO automations;
CREATE INDEX automations_due ON automations (next_due_at) WHERE enabled = 1 AND next_due_at IS NOT NULL;

-- Why it ended so, in a code.
ALTER TABLE occurrences ADD COLUMN reason TEXT;
-- Its code is at work since then. A start takes this back, and the code runs again.
ALTER TABLE occurrences ADD COLUMN started_at INTEGER;
ALTER TABLE occurrences ADD COLUMN ended_at INTEGER;
-- Those of what fired it.
ALTER TABLE occurrences ADD COLUMN labels TEXT CHECK (labels IS NULL OR json_valid(labels));
CREATE INDEX occurrences_of ON occurrences (bot, automation, created_at);
-- The latest time that was written down, for a clock that ran ahead.
CREATE INDEX occurrences_by_time ON occurrences (created_at);
CREATE INDEX occurrences_ended ON occurrences (ended_at) WHERE ended_at IS NOT NULL;
CREATE INDEX occurrences_folded ON occurrences (folded_into) WHERE folded_into IS NOT NULL;
CREATE INDEX occurrences_by_run ON occurrences (run_id) WHERE run_id IS NOT NULL;
CREATE INDEX deliveries_by_card ON deliveries (card_id);
CREATE INDEX deliveries_by_occurrence ON deliveries (occurrence_id);

-- A decision of the one place that says how something reaches the owner. Ids and codes, and no text.
CREATE TABLE attention_log (
  id INTEGER PRIMARY KEY NOT NULL,
  item_id TEXT NOT NULL,
  bot TEXT,
  space TEXT,
  kind TEXT NOT NULL,
  asked TEXT NOT NULL CHECK (asked IN ('row', 'card', 'notify', 'urgent')),
  channel TEXT NOT NULL CHECK (channel IN ('row', 'card', 'notify', 'urgent')),
  -- When it may be told, if not now.
  until INTEGER,
  reason TEXT,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX attention_by_item ON attention_log (item_id);
CREATE INDEX attention_by_time ON attention_log (created_at);

-- The firings of reminders that a device says itself while the host cannot be reached.
CREATE TABLE held_firings (
  device_id TEXT NOT NULL REFERENCES devices ON DELETE CASCADE,
  firing_id TEXT NOT NULL,
  rev TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (device_id, firing_id)
) STRICT;

-- The card `reminder`. See 0010 for how the table is made anew, and 0011 and 0016 for what else it has.
CREATE TABLE cards_next (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'crd_*' AND length(id) = 30),
  thread_id TEXT NOT NULL REFERENCES threads,
  run_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN (
    'text', 'question', 'draft', 'approval', 'file', 'progress', 'table', 'trip', 'digest', 'challenge',
    'sign_in', 'proposal', 'grant_renewal', 'notice', 'model_picker', 'view', 'house', 'secret_form',
    'mandate', 'reminder')),
  state TEXT NOT NULL CHECK (state IN ('open', 'resolved', 'expired', 'superseded', 'dismissed', 'lost')),
  body TEXT NOT NULL CHECK (json_valid(body)),
  created_by TEXT NOT NULL CHECK (created_by IN ('bot', 'engine')),
  action_id TEXT,
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  -- The body in words, made by code, for an app that does not know the kind yet.
  fallback TEXT,
  resolved_by TEXT,
  resolved_at INTEGER,
  created_at INTEGER NOT NULL
) STRICT;
INSERT INTO cards_next (id, thread_id, run_id, kind, state, body, created_by, action_id, labels, fallback,
  resolved_by, resolved_at, created_at)
SELECT id, thread_id, run_id, kind, state, body, created_by, action_id, labels, fallback, resolved_by, resolved_at, created_at
FROM cards ORDER BY rowid;
DROP TABLE cards;
ALTER TABLE cards_next RENAME TO cards;
CREATE INDEX cards_by_thread ON cards (thread_id);
CREATE INDEX cards_open ON cards (state) WHERE state = 'open';
CREATE INDEX cards_by_action ON cards (action_id) WHERE action_id IS NOT NULL;
CREATE INDEX cards_by_kind ON cards (kind, created_at);
CREATE INDEX cards_by_run ON cards (run_id) WHERE run_id IS NOT NULL;
CREATE INDEX cards_by_file ON cards (json_extract(body, '$.blob')) WHERE kind = 'file';
-- As 0011 has it: a trigger goes with its table.
CREATE TRIGGER views_of_card AFTER DELETE ON cards BEGIN
  DELETE FROM views WHERE card_id = OLD.id AND kept_at IS NULL;
END;
