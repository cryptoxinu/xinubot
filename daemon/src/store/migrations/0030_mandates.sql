-- What the owner signs once so that a bot can do one piece of work without asking again (R-153). A row says what holds
-- now: it can be less than what was signed, never more. `body` keeps the bytes of the last signed sheet.
CREATE TABLE mandates (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'mnd_*' AND length(id) = 30),
  -- Rises with each signed sheet. `revision` rises with every change that takes effect, by any route.
  version INTEGER NOT NULL CHECK (version >= 1),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  bot TEXT NOT NULL,
  space TEXT NOT NULL,
  everyday INTEGER NOT NULL CHECK (everyday IN (0, 1)),
  purpose TEXT NOT NULL,
  purpose_by TEXT NOT NULL CHECK (purpose_by IN ('owner', 'bot')),
  source TEXT,
  reach TEXT NOT NULL CHECK (json_valid(reach)),
  balance TEXT NOT NULL CHECK (json_valid(balance)),
  report TEXT NOT NULL CHECK (report IN ('each', 'brief', 'weekly', 'failures')),
  away_days INTEGER NOT NULL CHECK (away_days BETWEEN 1 AND 365),
  state TEXT NOT NULL CHECK (state IN ('in_force', 'stopped', 'ended', 'suspended')),
  state_reason TEXT,
  issued_at INTEGER NOT NULL,
  not_after INTEGER NOT NULL,
  device_id TEXT NOT NULL,
  body TEXT NOT NULL,
  key_id TEXT NOT NULL,
  signature TEXT NOT NULL,
  stopped_at INTEGER,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX mandates_of_bot ON mandates (bot, space, state);
-- "From now on" has one sheet to add to.
CREATE UNIQUE INDEX mandates_everyday ON mandates (bot, space) WHERE everyday = 1 AND state IN ('in_force', 'suspended');

-- A sheet that is offered and not signed. The labels and the source are those of the context that first asked, through
-- every edit.
CREATE TABLE mandate_drafts (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'prp_*' AND length(id) = 30),
  mandate_id TEXT NOT NULL,
  bot TEXT NOT NULL,
  space TEXT NOT NULL,
  why TEXT NOT NULL CHECK (why IN ('new', 'from_now_on', 'more', 'renewal', 'adoption', 'restore', 'number', 'signer')),
  base_revision INTEGER NOT NULL,
  draft TEXT NOT NULL CHECK (json_valid(draft)),
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  source TEXT,
  untrusted INTEGER NOT NULL CHECK (untrusted IN (0, 1)),
  run_id TEXT,
  action_id TEXT,
  card_id TEXT,
  -- The device that asked for it, or changed it last. None: a bot or code did.
  device_id TEXT,
  state TEXT NOT NULL CHECK (state IN ('open', 'accepted', 'rejected', 'lapsed')),
  decided_by TEXT,
  decided_at INTEGER,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX mandate_drafts_open ON mandate_drafts (mandate_id) WHERE state = 'open';
CREATE INDEX mandate_drafts_by_action ON mandate_drafts (action_id) WHERE action_id IS NOT NULL;

-- The owner's days and months, as each was when it opened. A change of the time zone or of the clock moves none.
CREATE TABLE periods (
  kind TEXT NOT NULL CHECK (kind IN ('day', 'month')),
  name TEXT NOT NULL,
  opens INTEGER NOT NULL,
  closes INTEGER NOT NULL CHECK (closes > opens),
  -- What was spent and counted in it is not known: 1 since a restore, 2 since the clock was set right.
  unsure INTEGER NOT NULL CHECK (unsure IN (0, 1, 2)),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (kind, opens)
) STRICT;

ALTER TABLE grants ADD COLUMN mandate_id TEXT;
ALTER TABLE grants ADD COLUMN covers TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(covers));
ALTER TABLE grants ADD COLUMN per_day INTEGER;
ALTER TABLE grants ADD COLUMN same_text INTEGER;
ALTER TABLE grants ADD COLUMN errand TEXT;
-- The first grant of a term that was signed again since: its uses are counted together.
ALTER TABLE grants ADD COLUMN line TEXT;
CREATE INDEX grants_of_mandate ON grants (mandate_id) WHERE mandate_id IS NOT NULL;
CREATE INDEX grants_by_line ON grants (line) WHERE line IS NOT NULL;

ALTER TABLE runs ADD COLUMN mandate TEXT;
CREATE INDEX runs_of_mandate ON runs (mandate) WHERE mandate IS NOT NULL;
-- Whoever makes a run below another cannot forget whose work it is.
CREATE TRIGGER runs_below_a_mandate AFTER INSERT ON runs WHEN NEW.parent_id IS NOT NULL AND NEW.mandate IS NULL BEGIN
  UPDATE runs SET mandate = (SELECT mandate FROM runs WHERE id = NEW.parent_id) WHERE id = NEW.id;
END;
ALTER TABLE automations ADD COLUMN mandate_id TEXT;

ALTER TABLE usage ADD COLUMN mandate TEXT;
ALTER TABLE usage ADD COLUMN attended TEXT NOT NULL DEFAULT 'unknown' CHECK (attended IN ('yes', 'no', 'unknown'));
-- The owner's day and month in which the request began, by name.
ALTER TABLE usage ADD COLUMN period_day TEXT;
ALTER TABLE usage ADD COLUMN period_month TEXT;
UPDATE usage SET attended = CASE (SELECT r.attended FROM runs r WHERE r.id = usage.run_id)
  WHEN 1 THEN 'yes' WHEN 0 THEN 'no' ELSE 'unknown' END;
CREATE INDEX usage_of_mandate ON usage (mandate, created_at) WHERE mandate IS NOT NULL;

-- The totals of the months keep both apart as well. See 0016 for what each column is.
CREATE TABLE usage_months_next (
  month TEXT NOT NULL,
  from_at INTEGER NOT NULL,
  bot TEXT NOT NULL,
  space TEXT NOT NULL,
  source TEXT NOT NULL,
  automation TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  profile TEXT NOT NULL,
  private_to TEXT NOT NULL,
  mandate TEXT NOT NULL,
  attended TEXT NOT NULL CHECK (attended IN ('yes', 'no', 'unknown')),
  requests INTEGER NOT NULL,
  input INTEGER NOT NULL,
  cached_read INTEGER NOT NULL,
  cache_write INTEGER NOT NULL,
  output INTEGER NOT NULL,
  cost_micro INTEGER NOT NULL,
  estimated INTEGER NOT NULL,
  assumed_free INTEGER NOT NULL,
  assumed_free_micro INTEGER NOT NULL,
  most_tokens_a_byte REAL,
  most_overrun REAL,
  dearest_search_micro INTEGER,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (month, from_at, bot, space, source, automation, provider, model, profile, private_to, mandate, attended)
) STRICT;
INSERT INTO usage_months_next (month, from_at, bot, space, source, automation, provider, model, profile, private_to,
  mandate, attended, requests, input, cached_read, cache_write, output, cost_micro, estimated, assumed_free,
  assumed_free_micro, most_tokens_a_byte, most_overrun, dearest_search_micro, created_at)
SELECT month, from_at, bot, space, source, automation, provider, model, profile, private_to, '', 'unknown', requests,
  input, cached_read, cache_write, output, cost_micro, estimated, assumed_free, assumed_free_micro, most_tokens_a_byte,
  most_overrun, dearest_search_micro, created_at
FROM usage_months;
DROP TABLE usage_months;
ALTER TABLE usage_months_next RENAME TO usage_months;
CREATE INDEX usage_months_by_provider ON usage_months (provider, from_at);

-- A standing grant counts only as a term of a mandate (R-162). What was signed before stays as it is, and one
-- selection offers all of it again.
UPDATE grants SET state = 'suspended', state_reason = 'no_mandate' WHERE scope = 'standing' AND state = 'in_force';

-- An open card that offers to renew them offers nothing any more, and the apps are told so.
INSERT INTO events (seq, thread_id, tseq, type, payload, at, created_at)
SELECT (SELECT max(seq) FROM events) + row_number() OVER (ORDER BY c.id), c.thread_id,
  (SELECT ifnull(max(e.tseq), 0) FROM events e WHERE e.thread_id = c.thread_id)
    + row_number() OVER (PARTITION BY c.thread_id ORDER BY c.id),
  'card.updated',
  json_object('card', json_object('id', c.id, 'threadId', c.thread_id, 'kind', c.kind, 'state', 'superseded',
    'body', json(c.body), 'createdBy', c.created_by)),
  (SELECT max(at) FROM events), (SELECT max(at) FROM events)
FROM cards c WHERE c.kind = 'grant_renewal' AND c.state = 'open' AND EXISTS (SELECT 1 FROM events);

-- The card `mandate` takes the place of `grant_renewal`, whose old ones stay readable. See 0010 for how the table is
-- made anew, and 0011 and 0016 for what else it has.
CREATE TABLE cards_next (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'crd_*' AND length(id) = 30),
  thread_id TEXT NOT NULL REFERENCES threads,
  run_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN (
    'text', 'question', 'draft', 'approval', 'file', 'progress', 'table', 'trip', 'digest', 'challenge',
    'sign_in', 'proposal', 'grant_renewal', 'notice', 'model_picker', 'view', 'house', 'secret_form',
    'mandate')),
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
SELECT id, thread_id, run_id, kind, CASE WHEN kind = 'grant_renewal' AND state = 'open' THEN 'superseded' ELSE state END,
  body, created_by, action_id, labels, fallback, resolved_by, resolved_at, created_at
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

-- What a term was used for today is counted from what went out.
CREATE INDEX actions_by_authority ON actions (authorised_by, dispatched_at) WHERE authorised_by LIKE 'grant:%';
