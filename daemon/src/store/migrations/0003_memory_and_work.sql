-- Memory, wiki, voices, tasks, automations and trackers. Names and columns: docs/plan/07-contracts.md, section 2.

CREATE TABLE entities (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'ent_*' AND length(id) = 30),
  space TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('person', 'org', 'place', 'channel', 'other')),
  name TEXT NOT NULL,
  handles TEXT NOT NULL CHECK (json_valid(handles)),
  audience TEXT,
  audience_confirmed INTEGER NOT NULL CHECK (audience_confirmed IN (0, 1)),
  voice_pin TEXT,
  merged_into TEXT,
  origin TEXT NOT NULL CHECK (origin IN ('owner', 'agent', 'untrusted', 'imported', 'system')),
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE contacts_sent (
  account_id TEXT NOT NULL,
  handle TEXT NOT NULL,
  first_confirmed_at INTEGER NOT NULL,
  last_confirmed_at INTEGER NOT NULL,
  count INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, handle)
) STRICT;

CREATE TABLE facts (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'fct_*' AND length(id) = 30),
  scope TEXT NOT NULL,
  space TEXT,
  subject TEXT NOT NULL,
  predicate TEXT NOT NULL,
  value TEXT NOT NULL,
  valid_from INTEGER NOT NULL,
  valid_to INTEGER,
  superseded_by TEXT,
  origin TEXT NOT NULL CHECK (origin IN ('owner', 'agent', 'untrusted', 'imported', 'system')),
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  sensitivity TEXT NOT NULL CHECK (sensitivity IN ('normal', 'sensitive')),
  source_msg TEXT,
  confidence REAL NOT NULL,
  search_terms TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  CHECK (space IS NOT NULL OR scope = 'owner')
) STRICT;

CREATE TABLE chunks (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'chk_*' AND length(id) = 30),
  scope TEXT NOT NULL,
  space TEXT,
  path TEXT NOT NULL,
  heading TEXT NOT NULL,
  text TEXT NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('owner', 'agent', 'untrusted', 'imported', 'system')),
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  file_sha TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE wiki_pages (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'wkp_*' AND length(id) = 30),
  space TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('person', 'company', 'project', 'trip')),
  anchor TEXT,
  title_key TEXT NOT NULL,
  title TEXT NOT NULL,
  aliases TEXT NOT NULL CHECK (json_valid(aliases)),
  rev INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('candidate', 'live', 'closed')),
  closed_by TEXT,
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  written_at INTEGER,
  read_at INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE (space, anchor)
) STRICT;
-- A person has an anchor, and two people may share a name.
CREATE UNIQUE INDEX wiki_pages_title ON wiki_pages (space, title_key) WHERE anchor IS NULL;

CREATE TABLE wiki_sources (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'wks_*' AND length(id) = 30),
  space TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('mail', 'added', 'said')),
  account_id TEXT,
  binding TEXT,
  item_digest TEXT NOT NULL,
  ref TEXT CHECK (json_valid(ref)),
  title TEXT,
  blob TEXT,
  text TEXT,
  at INTEGER NOT NULL,
  by_owner INTEGER NOT NULL CHECK (by_owner IN (0, 1)),
  text_digest TEXT,
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  state TEXT NOT NULL CHECK (state IN ('present', 'gone', 'refused', 'blocked', 'fetching')),
  blocked_by TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (space, item_digest),
  CHECK (blob IS NULL OR kind = 'added'),
  CHECK (text IS NULL OR kind = 'said')
) STRICT;

CREATE TABLE wiki_links (
  page_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('waiting', 'claimed', 'done', 'failed')),
  queued_at INTEGER NOT NULL,
  failures INTEGER NOT NULL,
  read_to INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (page_id, source_id)
) STRICT;

CREATE TABLE wiki_lines (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'wkl_*' AND length(id) = 30),
  page_id TEXT NOT NULL,
  section TEXT NOT NULL,
  n INTEGER NOT NULL,
  text TEXT NOT NULL,
  sources TEXT NOT NULL CHECK (json_valid(sources)),
  written_rev INTEGER NOT NULL,
  hidden_by TEXT,
  by_owner INTEGER NOT NULL CHECK (by_owner IN (0, 1)),
  against TEXT,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE wiki_nights (
  day TEXT PRIMARY KEY NOT NULL,
  calls INTEGER NOT NULL,
  micro INTEGER NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE proposals (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'prp_*' AND length(id) = 30),
  kind TEXT NOT NULL CHECK (kind IN (
    'fact', 'memory_file', 'soul', 'skill', 'voice_rule', 'audience', 'rule', 'automation', 'bot', 'exemplar',
    'recipe', 'tracker_field', 'home_edit', 'extension')),
  target TEXT NOT NULL,
  diff TEXT NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('owner', 'agent', 'untrusted', 'imported', 'system')),
  source TEXT NOT NULL CHECK (json_valid(source)),
  tainted INTEGER NOT NULL CHECK (tainted IN (0, 1)),
  contradicts TEXT,
  wanted_count INTEGER NOT NULL,
  last_wanted_at INTEGER,
  state TEXT NOT NULL CHECK (state IN ('open', 'accepted', 'rejected', 'lapsed')),
  decided_by TEXT,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE imports (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('recipe', 'folder', 'extension', 'samples', 'people')),
  state TEXT NOT NULL CHECK (state IN ('reading', 'ready', 'failed')),
  source_blob TEXT,
  report TEXT NOT NULL CHECK (json_valid(report)),
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE tombstones (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'tmb_*' AND length(id) = 30),
  kind TEXT NOT NULL,
  match TEXT NOT NULL CHECK (json_valid(match)),
  reason TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('suppress', 'purge')),
  git_objects TEXT CHECK (json_valid(git_objects)),
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE commit_map (
  old_commit TEXT NOT NULL,
  new_commit TEXT NOT NULL,
  tombstone_id TEXT NOT NULL REFERENCES tombstones,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE memory_audit (
  id TEXT PRIMARY KEY NOT NULL,
  op TEXT NOT NULL,
  target TEXT NOT NULL,
  before TEXT,
  after TEXT,
  origin TEXT NOT NULL CHECK (origin IN ('owner', 'agent', 'untrusted', 'imported', 'system')),
  run_id TEXT,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE style_events (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'sty_*' AND length(id) = 30),
  draft_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  bot TEXT NOT NULL,
  space TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('mail', 'slack', 'text')),
  kind TEXT NOT NULL CHECK (kind IN ('accepted', 'edited', 'rewritten', 'discarded')),
  voice TEXT NOT NULL,
  voice_version INTEGER NOT NULL,
  exemplar_ids TEXT NOT NULL CHECK (json_valid(exemplar_ids)),
  model TEXT NOT NULL,
  model_revision TEXT NOT NULL,
  draft_blob TEXT NOT NULL,
  final_blob TEXT,
  diff TEXT,
  changed_share REAL,
  recipient_audience TEXT NOT NULL,
  lint TEXT NOT NULL CHECK (json_valid(lint)),
  origin TEXT NOT NULL CHECK (origin IN ('owner', 'agent', 'untrusted', 'imported', 'system')),
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE recall_log (
  id TEXT PRIMARY KEY NOT NULL,
  run_id TEXT NOT NULL,
  query TEXT NOT NULL,
  gated INTEGER NOT NULL CHECK (gated IN (0, 1)),
  items TEXT NOT NULL CHECK (json_valid(items)),
  tokens INTEGER NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('owner', 'agent', 'untrusted', 'imported', 'system')),
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE tasks (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'tsk_*' AND length(id) = 30),
  space TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('open', 'claimed', 'done', 'cancelled')),
  origin TEXT NOT NULL CHECK (origin IN ('owner', 'agent', 'untrusted', 'imported', 'system')),
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  spaces TEXT NOT NULL CHECK (json_valid(spaces)),
  mode TEXT NOT NULL CHECK (mode IN ('read_only', 'ask', 'run_everything')),
  root_run_id TEXT,
  from_bot TEXT,
  to_bot TEXT,
  claimed_by TEXT,
  lease_until INTEGER,
  thread_id TEXT,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE automations (
  bot TEXT NOT NULL,
  slug TEXT NOT NULL,
  file_sha TEXT NOT NULL,
  version INTEGER NOT NULL,
  approved_version INTEGER,
  approved_digest TEXT,
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  priority TEXT NOT NULL CHECK (priority IN ('low', 'normal', 'high')),
  provenance TEXT NOT NULL CHECK (provenance IN ('user', 'bot', 'template', 'imported')),
  unread_count INTEGER NOT NULL,
  failure_count INTEGER NOT NULL,
  budget_hits INTEGER NOT NULL,
  holds TEXT NOT NULL CHECK (json_valid(holds)),
  next_due_at INTEGER,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (bot, slug)
) STRICT;

CREATE TABLE occurrences (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'occ_*' AND length(id) = 30),
  bot TEXT NOT NULL,
  automation TEXT NOT NULL,
  trigger_key TEXT NOT NULL,
  due_at INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN (
    'due', 'gated_out', 'running', 'done', 'nothing_to_do', 'failed', 'skipped', 'coalesced')),
  folded_into TEXT,
  run_id TEXT,
  event_blob TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (bot, automation, trigger_key)
) STRICT;

CREATE TABLE deliveries (
  occurrence_id TEXT NOT NULL REFERENCES occurrences,
  card_id TEXT NOT NULL,
  dedupe_key TEXT PRIMARY KEY NOT NULL,
  delivered_at INTEGER,
  seen_at INTEGER,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE system_jobs (
  name TEXT PRIMARY KEY NOT NULL,
  schedule TEXT NOT NULL,
  next_due_at INTEGER NOT NULL,
  last_run_at INTEGER,
  last_result TEXT,
  failure_count INTEGER NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE collections (
  space TEXT NOT NULL,
  slug TEXT NOT NULL,
  schema TEXT NOT NULL CHECK (json_valid(schema)),
  views TEXT NOT NULL CHECK (json_valid(views)),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (space, slug)
) STRICT;

CREATE TABLE records (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'rec_*' AND length(id) = 30),
  space TEXT NOT NULL,
  collection TEXT NOT NULL,
  data TEXT NOT NULL CHECK (json_valid(data)),
  rev INTEGER NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('owner', 'agent', 'untrusted', 'imported', 'system')),
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  updated_by_run TEXT,
  deleted_at INTEGER,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE record_history (
  id TEXT PRIMARY KEY NOT NULL,
  record_id TEXT NOT NULL REFERENCES records,
  rev INTEGER NOT NULL,
  before TEXT NOT NULL CHECK (json_valid(before)),
  after TEXT NOT NULL CHECK (json_valid(after)),
  evidence TEXT NOT NULL CHECK (json_valid(evidence)),
  undone_by TEXT,
  run_id TEXT,
  origin TEXT NOT NULL CHECK (origin IN ('owner', 'agent', 'untrusted', 'imported', 'system')),
  at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE INDEX facts_in_force ON facts (scope, subject, predicate) WHERE superseded_by IS NULL;
CREATE INDEX chunks_by_path ON chunks (path);
CREATE INDEX entities_by_space ON entities (space, name);
CREATE INDEX tasks_open ON tasks (space, state) WHERE state IN ('open', 'claimed');
CREATE INDEX proposals_open ON proposals (kind) WHERE state = 'open';
CREATE INDEX occurrences_due ON occurrences (due_at) WHERE state = 'due';
CREATE INDEX records_by_collection ON records (space, collection);
CREATE INDEX record_history_by_record ON record_history (record_id, rev);

CREATE VIRTUAL TABLE chunks_fts
  USING fts5 (id UNINDEXED, heading, text, tokenize = 'porter unicode61 remove_diacritics 2');
CREATE VIRTUAL TABLE facts_fts
  USING fts5 (id UNINDEXED, subject, predicate, value, search_terms, tokenize = 'porter unicode61 remove_diacritics 2');
INSERT INTO chunks_fts (chunks_fts, rank) VALUES ('secure-delete', 1);
INSERT INTO facts_fts (facts_fts, rank) VALUES ('secure-delete', 1);
