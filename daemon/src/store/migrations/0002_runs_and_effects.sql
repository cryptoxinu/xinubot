-- Runs, effects, policy and cost. Names and columns: docs/plan/07-contracts.md, section 2.

CREATE TABLE runs (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'run_*' AND length(id) = 30),
  root_id TEXT NOT NULL,
  parent_id TEXT,
  thread_id TEXT NOT NULL REFERENCES threads,
  bot TEXT NOT NULL,
  space TEXT NOT NULL,
  source TEXT NOT NULL,
  automation TEXT,
  occurrence_id TEXT,
  mode TEXT NOT NULL CHECK (mode IN ('read_only', 'ask', 'run_everything')),
  attended INTEGER NOT NULL CHECK (attended IN (0, 1)),
  state TEXT NOT NULL CHECK (state IN (
    'queued', 'running', 'needs_owner', 'succeeded', 'nothing_to_do', 'failed', 'cancelled', 'outcome_unknown',
    'out_of_budget')),
  state_reason TEXT,
  needs TEXT CHECK (needs IN (
    'approval', 'question', 'challenge', 'unlock', 'sign_in', 'child', 'owner_takeover', 'limit',
    'draft_review')),
  wait_ref TEXT,
  wait_until INTEGER,
  model TEXT NOT NULL,
  lane TEXT NOT NULL CHECK (lane IN ('native', 'runtime')),
  deadline_at INTEGER,
  budget_micro INTEGER NOT NULL,
  spent_micro INTEGER NOT NULL,
  generation INTEGER NOT NULL,
  lease_owner TEXT,
  lease_until INTEGER,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE steps (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'stp_*' AND length(id) = 30),
  run_id TEXT NOT NULL REFERENCES runs,
  n INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('model', 'tool')),
  tool TEXT,
  operation TEXT,
  args_digest TEXT,
  result_blob TEXT,
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  status TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE leases (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'lse_*' AND length(id) = 30),
  kind TEXT NOT NULL CHECK (kind IN ('tab', 'desktop', 'runtime_session', 'container', 'vm', 'live_view', 'action')),
  run_id TEXT,
  resource TEXT NOT NULL,
  pinned INTEGER NOT NULL CHECK (pinned IN (0, 1)),
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE drafts (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'drf_*' AND length(id) = 30),
  card_id TEXT NOT NULL,
  thread_id TEXT NOT NULL REFERENCES threads,
  run_id TEXT NOT NULL,
  intent_id TEXT NOT NULL,
  bot TEXT NOT NULL,
  space TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('mail', 'slack', 'text')),
  account_id TEXT NOT NULL,
  target TEXT NOT NULL CHECK (json_valid(target)),
  text_blob TEXT NOT NULL,
  with_signature INTEGER NOT NULL CHECK (with_signature IN (0, 1)),
  language TEXT NOT NULL,
  newest_message_id TEXT,
  claims TEXT NOT NULL CHECK (json_valid(claims)),
  voice TEXT NOT NULL,
  voice_version INTEGER NOT NULL,
  voice_reason TEXT NOT NULL,
  thread_audience TEXT,
  exemplar_ids TEXT NOT NULL CHECK (json_valid(exemplar_ids)),
  model TEXT NOT NULL,
  model_revision TEXT NOT NULL,
  lint_version INTEGER NOT NULL,
  lint TEXT NOT NULL CHECK (json_valid(lint)),
  state TEXT NOT NULL CHECK (state IN ('open', 'prepared', 'handed_off', 'sending', 'sent', 'discarded', 'expired')),
  handoff_id TEXT,
  action_id TEXT,
  edited_at INTEGER NOT NULL,
  rev INTEGER NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE handoffs (
  id TEXT PRIMARY KEY NOT NULL,
  draft_id TEXT NOT NULL,
  intent_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  target_key TEXT NOT NULL,
  text_digest TEXT NOT NULL,
  device_id TEXT NOT NULL,
  rev INTEGER NOT NULL,
  at INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('open', 'reported', 'seen', 'not_sent', 'unknown')),
  ended_at INTEGER,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE actions (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'act_*' AND length(id) = 30),
  run_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  intent_id TEXT,
  bot TEXT NOT NULL,
  space TEXT NOT NULL,
  tool TEXT NOT NULL,
  operation TEXT NOT NULL,
  account TEXT,
  binding INTEGER NOT NULL,
  target TEXT NOT NULL CHECK (json_valid(target)),
  target_key TEXT,
  machine TEXT NOT NULL,
  payload_blob TEXT NOT NULL,
  text_digest TEXT,
  digest TEXT NOT NULL,
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  facts TEXT NOT NULL CHECK (json_valid(facts)),
  policy_version INTEGER NOT NULL,
  decision TEXT NOT NULL CHECK (json_valid(decision)),
  epoch INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN (
    'proposed', 'approved', 'dispatched', 'confirmed', 'unconfirmed', 'failed', 'refused', 'expired',
    'superseded')),
  authorised_by TEXT,
  undo_until INTEGER,
  idempotency_key TEXT,
  receipt TEXT CHECK (json_valid(receipt)),
  receipt_level TEXT CHECK (receipt_level IN ('submitted', 'read_back')),
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE approvals (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'apr_*' AND length(id) = 30),
  action_id TEXT NOT NULL REFERENCES actions,
  decision TEXT NOT NULL CHECK (decision IN ('once', 'task', 'always', 'never', 'deny')),
  device_id TEXT NOT NULL,
  body TEXT CHECK (json_valid(body)),
  key_id TEXT,
  signature TEXT,
  consumed_at INTEGER,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  CHECK (decision = 'deny' OR (body IS NOT NULL AND key_id IS NOT NULL AND signature IS NOT NULL))
) STRICT;

CREATE TABLE grants (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'grt_*' AND length(id) = 30),
  tool TEXT NOT NULL,
  operation TEXT NOT NULL,
  subject TEXT NOT NULL CHECK (json_valid(subject)),
  bot TEXT NOT NULL,
  space TEXT NOT NULL,
  covers_tainted INTEGER NOT NULL CHECK (covers_tainted IN (0, 1)),
  covers_disclosure INTEGER NOT NULL CHECK (covers_disclosure IN (0, 1)),
  scope TEXT NOT NULL CHECK (scope IN ('standing', 'task')),
  run_id TEXT,
  state TEXT NOT NULL CHECK (state IN ('in_force', 'suspended', 'revoked')),
  max_uses INTEGER,
  uses INTEGER NOT NULL,
  issued_at INTEGER NOT NULL,
  not_after INTEGER NOT NULL,
  device_id TEXT NOT NULL,
  body TEXT NOT NULL,
  key_id TEXT NOT NULL,
  signature TEXT NOT NULL,
  binding INTEGER NOT NULL,
  revoked_at INTEGER,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE denials (
  id TEXT PRIMARY KEY NOT NULL,
  tool TEXT NOT NULL,
  operation TEXT NOT NULL,
  subject TEXT NOT NULL CHECK (json_valid(subject)),
  bot TEXT,
  reason TEXT,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE policy_items (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('thing_setting', 'text_rule', 'limit', 'provider_entry', 'bot_permission')),
  key TEXT NOT NULL,
  value TEXT NOT NULL CHECK (json_valid(value)),
  state TEXT NOT NULL CHECK (state IN ('in_force', 'pending')),
  confirmed_by TEXT,
  signature TEXT,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE policy_log (
  id TEXT PRIMARY KEY NOT NULL,
  action_id TEXT,
  run_id TEXT NOT NULL,
  step INTEGER NOT NULL,
  rule_id TEXT NOT NULL,
  answer TEXT NOT NULL,
  at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  CHECK (step IN (1, 2, 3, 4, 5, 6, 7))
) STRICT;

CREATE TABLE audit_log (
  n INTEGER PRIMARY KEY,
  prev_hash TEXT NOT NULL,
  hash TEXT NOT NULL,
  kind TEXT NOT NULL,
  body TEXT NOT NULL CHECK (json_valid(body)),
  salt TEXT NOT NULL,
  body_digest TEXT NOT NULL,
  at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE usage (
  id TEXT PRIMARY KEY NOT NULL,
  run_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  reservation_id TEXT NOT NULL,
  bot TEXT NOT NULL,
  space TEXT NOT NULL,
  source TEXT NOT NULL,
  automation TEXT,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  input INTEGER NOT NULL,
  cached_read INTEGER NOT NULL,
  cache_write INTEGER NOT NULL,
  output INTEGER NOT NULL,
  units TEXT NOT NULL CHECK (json_valid(units)),
  request_bytes INTEGER NOT NULL,
  cost_micro INTEGER NOT NULL,
  estimated INTEGER NOT NULL CHECK (estimated IN (0, 1)),
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE reservations (
  id TEXT PRIMARY KEY NOT NULL,
  run_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  limits TEXT NOT NULL CHECK (json_valid(limits)),
  amount_micro INTEGER NOT NULL,
  price_version INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('held', 'settled', 'released')),
  settled_at INTEGER,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE prices (
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  version INTEGER NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('catalogue', 'owner')),
  input_micro_per_m INTEGER,
  cached_micro_per_m INTEGER,
  cache_write_micro_per_m INTEGER,
  output_micro_per_m INTEGER,
  unit_prices TEXT CHECK (json_valid(unit_prices)),
  tiers TEXT CHECK (json_valid(tiers)),
  valid_from INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  CHECK (source = 'owner' OR 0 NOT IN (ifnull(input_micro_per_m, 1), ifnull(cached_micro_per_m, 1), ifnull(cache_write_micro_per_m, 1), ifnull(output_micro_per_m, 1)))
) STRICT;

CREATE TABLE credits (
  provider TEXT NOT NULL,
  loaded_micro INTEGER NOT NULL,
  loaded_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE breakers (
  provider TEXT PRIMARY KEY NOT NULL,
  state TEXT NOT NULL,
  until INTEGER NOT NULL,
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE UNIQUE INDEX runs_one_queued ON runs (thread_id) WHERE state = 'queued';
CREATE UNIQUE INDEX runs_one_active ON runs (thread_id) WHERE state IN ('running', 'needs_owner');
CREATE INDEX runs_by_root ON runs (root_id);
CREATE UNIQUE INDEX steps_by_run ON steps (run_id, n);
CREATE UNIQUE INDEX actions_by_key ON actions (idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX actions_by_target ON actions (target_key) WHERE target_key IS NOT NULL;
CREATE INDEX actions_by_intent ON actions (intent_id) WHERE intent_id IS NOT NULL;
CREATE INDEX actions_by_run ON actions (run_id);
CREATE INDEX actions_in_flight ON actions (state) WHERE state IN ('approved', 'dispatched', 'unconfirmed');
CREATE INDEX handoffs_by_target ON handoffs (target_key);
CREATE INDEX handoffs_by_intent ON handoffs (intent_id);
CREATE INDEX drafts_by_card ON drafts (card_id);
CREATE INDEX usage_by_time ON usage (created_at);
CREATE INDEX usage_by_run ON usage (run_id);
CREATE INDEX reservations_held ON reservations (state) WHERE state = 'held';

-- A price of zero is stated by the owner and never by a catalogue, for a unit or a tier too.
CREATE TRIGGER prices_no_zero_insert BEFORE INSERT ON prices
WHEN NEW.source <> 'owner' AND (
  EXISTS (SELECT 1 FROM json_tree(ifnull(NEW.unit_prices, '{}')) WHERE atom = 0)
  OR EXISTS (SELECT 1 FROM json_tree(ifnull(NEW.tiers, '{}')) WHERE atom = 0 AND key LIKE '%micro%'))
BEGIN SELECT RAISE (ABORT, 'a price of zero needs the owner'); END;
CREATE TRIGGER prices_no_update BEFORE UPDATE ON prices
BEGIN SELECT RAISE (ABORT, 'a price is replaced by a new version'); END;

CREATE TRIGGER audit_log_no_delete BEFORE DELETE ON audit_log
BEGIN SELECT RAISE (ABORT, 'audit_log is append-only'); END;
CREATE TRIGGER audit_log_no_update BEFORE UPDATE OF n, prev_hash, hash, kind, body_digest, at, created_at ON audit_log
BEGIN SELECT RAISE (ABORT, 'audit_log is append-only'); END;
