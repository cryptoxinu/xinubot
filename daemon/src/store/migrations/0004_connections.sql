-- Accounts, channels, folders and caches. Names and columns: docs/plan/07-contracts.md, section 2.

CREATE TABLE accounts (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'acc_*' AND length(id) = 30),
  space TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN (
    'suite', 'mail', 'calendar', 'contacts', 'slack', 'telegram', 'site', 'mcp', 'provider', 'apple_messages',
    'apple_contacts', 'apple_calendar', 'apple_reminders', 'apple_notes')),
  label TEXT NOT NULL,
  origin_url TEXT,
  tier INTEGER,
  state TEXT NOT NULL CHECK (state IN ('ok', 'needs_sign_in', 'removing')),
  paused INTEGER NOT NULL CHECK (paused IN (0, 1)),
  identity_key TEXT,
  binding INTEGER NOT NULL,
  generation INTEGER NOT NULL,
  rev INTEGER NOT NULL,
  config TEXT NOT NULL CHECK (json_valid(config)),
  created_at INTEGER NOT NULL,
  UNIQUE (identity_key),
  CHECK (tier IN (0, 1, 2))
) STRICT;

CREATE TABLE telegram_messages (
  seq INTEGER PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts,
  chat_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  sender TEXT NOT NULL,
  chat_title TEXT NOT NULL,
  text TEXT NOT NULL,
  edited_at INTEGER,
  attachment TEXT CHECK (json_valid(attachment)),
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  withheld INTEGER NOT NULL CHECK (withheld IN (0, 1)),
  created_at INTEGER NOT NULL,
  UNIQUE (account_id, chat_id, message_id)
) STRICT;

CREATE TABLE folders (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'fld_*' AND length(id) = 30),
  space TEXT NOT NULL,
  label TEXT NOT NULL,
  path TEXT NOT NULL,
  opened_by TEXT NOT NULL CHECK (opened_by IN ('daemon', 'helper')),
  access TEXT NOT NULL CHECK (access IN ('read', 'write')),
  device_id TEXT NOT NULL,
  body TEXT NOT NULL,
  key_id TEXT NOT NULL,
  signature TEXT NOT NULL,
  revoked_at INTEGER,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE cursors (
  account_id TEXT NOT NULL,
  stream TEXT NOT NULL,
  position TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, stream)
) STRICT;

CREATE TABLE cache (
  key TEXT PRIMARY KEY NOT NULL,
  space TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('search', 'fetch')),
  blob TEXT NOT NULL,
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  fetched_at INTEGER NOT NULL,
  ttl INTEGER NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE UNIQUE INDEX accounts_one_site ON accounts (space, origin_url) WHERE kind = 'site';
CREATE INDEX telegram_messages_by_time ON telegram_messages (at);

CREATE VIRTUAL TABLE telegram_messages_fts
  USING fts5 (sender, chat_title, text, tokenize = 'porter unicode61 remove_diacritics 2');
INSERT INTO telegram_messages_fts (telegram_messages_fts, rank) VALUES ('secure-delete', 1);
