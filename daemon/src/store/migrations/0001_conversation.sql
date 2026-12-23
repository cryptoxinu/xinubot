-- Devices, conversation, blobs and the state both apps share. Names and columns: docs/plan/07-contracts.md, section 2.

CREATE TABLE meta (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE devices (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'dev_*' AND length(id) = 30),
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('phone', 'mac', 'cli', 'node')),
  host_installed INTEGER NOT NULL CHECK (host_installed IN (0, 1)),
  host_tag TEXT,
  state TEXT NOT NULL CHECK (state IN ('enrolled', 'revoked')),
  sign_pub TEXT NOT NULL,
  sign_key_id TEXT NOT NULL,
  namespaces TEXT NOT NULL CHECK (json_valid(namespaces)),
  capabilities TEXT NOT NULL CHECK (json_valid(capabilities)),
  revoked_at INTEGER,
  last_seen_at INTEGER NOT NULL,
  time_zone TEXT,
  build_expires_at INTEGER,
  last_owner_act_at INTEGER,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE approval_keys (
  key_id TEXT PRIMARY KEY NOT NULL,
  device_id TEXT NOT NULL REFERENCES devices,
  pub TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'active', 'retired')),
  owner TEXT CHECK (json_valid(owner)),
  offer TEXT CHECK (json_valid(offer)),
  replaces TEXT,
  activated_at INTEGER,
  retired_at INTEGER,
  retired_why TEXT CHECK (retired_why IN ('dropped', 'replaced', 'revoked')),
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE push_tokens (
  device_id TEXT NOT NULL REFERENCES devices,
  kind TEXT NOT NULL CHECK (kind IN ('alert', 'live_activity')),
  token TEXT PRIMARY KEY NOT NULL,
  environment TEXT NOT NULL,
  topic TEXT NOT NULL,
  push_key TEXT NOT NULL,
  run_id TEXT,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE threads (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'thr_*' AND length(id) = 30),
  bot TEXT NOT NULL,
  space TEXT NOT NULL,
  title TEXT NOT NULL,
  session_no INTEGER NOT NULL,
  model_choice TEXT CHECK (model_choice IN ('writing')),
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  taint_sources TEXT NOT NULL CHECK (json_valid(taint_sources)),
  private_to TEXT,
  archived_at INTEGER,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE events (
  seq INTEGER PRIMARY KEY,
  thread_id TEXT,
  tseq INTEGER,
  type TEXT NOT NULL,
  payload TEXT NOT NULL CHECK (json_valid(payload)),
  at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (thread_id, tseq),
  CHECK ((thread_id IS NULL) = (tseq IS NULL))
) STRICT;

CREATE TABLE messages (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'msg_*' AND length(id) = 30),
  thread_id TEXT NOT NULL REFERENCES threads,
  role TEXT NOT NULL CHECK (role IN ('owner', 'bot', 'system', 'peer')),
  source TEXT NOT NULL CHECK (source IN ('owner', 'automation', 'bot', 'system')),
  blocks TEXT NOT NULL CHECK (json_valid(blocks)),
  device_id TEXT,
  client_op_id TEXT,
  run_id TEXT,
  origin TEXT NOT NULL CHECK (origin IN ('owner', 'agent', 'untrusted', 'imported', 'system')),
  created_at INTEGER NOT NULL,
  UNIQUE (device_id, client_op_id)
) STRICT;

CREATE TABLE client_ops (
  device_id TEXT NOT NULL,
  client_op_id TEXT NOT NULL,
  route TEXT NOT NULL,
  body_digest TEXT,
  status TEXT NOT NULL,
  response TEXT CHECK (json_valid(response)),
  account_id TEXT,
  generation INTEGER,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (device_id, client_op_id)
) STRICT;

CREATE TABLE cards (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'crd_*' AND length(id) = 30),
  thread_id TEXT NOT NULL REFERENCES threads,
  run_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN (
    'text', 'question', 'draft', 'approval', 'file', 'progress', 'table', 'trip', 'digest', 'challenge',
    'sign_in', 'proposal', 'grant_renewal', 'notice')),
  state TEXT NOT NULL CHECK (state IN ('open', 'resolved', 'expired', 'superseded', 'dismissed', 'lost')),
  body TEXT NOT NULL CHECK (json_valid(body)),
  created_by TEXT NOT NULL CHECK (created_by IN ('bot', 'engine')),
  action_id TEXT,
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  resolved_by TEXT,
  resolved_at INTEGER,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE owner_state (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL CHECK (json_valid(value)),
  rev INTEGER NOT NULL,
  state_seq INTEGER NOT NULL,
  device_id TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (state_seq)
) STRICT;

CREATE TABLE sessions (
  id TEXT PRIMARY KEY NOT NULL,
  thread_id TEXT NOT NULL REFERENCES threads,
  session_no INTEGER NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('new', 'idle', 'reset', 'compaction', 'purge')),
  prefix_sha TEXT NOT NULL,
  prefix_blob TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  compacted_from TEXT,
  observation_blob TEXT,
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE blobs (
  sha256 TEXT PRIMARY KEY NOT NULL,
  size INTEGER NOT NULL,
  media_type TEXT NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('owner', 'agent', 'untrusted', 'imported', 'system')),
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  refs INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  CHECK (refs >= 0)
) STRICT;

CREATE INDEX messages_by_thread ON messages (thread_id, created_at);
CREATE INDEX messages_unread ON messages (thread_id) WHERE run_id IS NULL AND role = 'owner';
CREATE INDEX cards_by_thread ON cards (thread_id);
CREATE INDEX cards_open ON cards (state) WHERE state = 'open';
CREATE INDEX blobs_unused ON blobs (created_at) WHERE refs = 0;
CREATE UNIQUE INDEX approval_keys_one_active ON approval_keys (device_id) WHERE state = 'active';

-- The rowid of a mirror is the rowid of its source row. So this database is never given a VACUUM, which may change them.
CREATE VIRTUAL TABLE messages_fts USING fts5 (id UNINDEXED, text, tokenize = 'porter unicode61 remove_diacritics 2');
INSERT INTO messages_fts (messages_fts, rank) VALUES ('secure-delete', 1);

CREATE TRIGGER events_no_delete BEFORE DELETE ON events
BEGIN SELECT RAISE (ABORT, 'events is append-only'); END;
CREATE TRIGGER events_no_update BEFORE UPDATE OF seq, thread_id, tseq, type, at, created_at ON events
BEGIN SELECT RAISE (ABORT, 'events is append-only'); END;
CREATE TRIGGER approval_keys_no_delete BEFORE DELETE ON approval_keys
BEGIN SELECT RAISE (ABORT, 'an approval key is never deleted'); END;
CREATE TRIGGER threads_space_fixed BEFORE UPDATE OF space ON threads WHEN NEW.space IS NOT OLD.space
BEGIN SELECT RAISE (ABORT, 'the space of a thread is fixed'); END;

CREATE TRIGGER meta_epoch_rises BEFORE UPDATE ON meta
  WHEN OLD.key = 'epoch' AND (NEW.key <> 'epoch' OR CAST(NEW.value AS INTEGER) <= CAST(OLD.value AS INTEGER))
BEGIN SELECT RAISE (ABORT, 'the epoch only rises'); END;
CREATE TRIGGER meta_digest_key_fixed BEFORE UPDATE ON meta WHEN OLD.key = 'digest_key'
BEGIN SELECT RAISE (ABORT, 'the digest key is fixed'); END;
CREATE TRIGGER meta_no_delete BEFORE DELETE ON meta
  WHEN OLD.key IN ('epoch', 'digest_key', 'schema_version') OR OLD.key GLOB 'migration:*'
BEGIN SELECT RAISE (ABORT, 'this row of meta is never deleted'); END;

-- The newest message of the bot in a thread, and the newest count of the inbox.
CREATE INDEX events_bot_messages ON events (thread_id, seq)
  WHERE type = 'message.created' AND json_extract(payload, '$.message.role') = 'bot';
CREATE INDEX events_inbox ON events (seq) WHERE type = 'inbox.changed';
