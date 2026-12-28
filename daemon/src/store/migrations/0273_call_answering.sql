-- The sheets of the phone service (R-697) and of answering the owner's telephone (R-698), who called, and what was promised.

-- `offered` waits for a signature; `on` is in force; `off` and `closed` are the last one that was, so that it need not be
-- filled in again. `closed`: the service takes no more calls of this account, and `problem` says so.
CREATE TABLE call_sheets (
  kind TEXT NOT NULL CHECK (kind IN ('line', 'answering')),
  state TEXT NOT NULL CHECK (state IN ('offered', 'on', 'off', 'closed')),
  sheet TEXT NOT NULL CHECK (json_valid(sheet)),
  authority TEXT CHECK (authority IS NULL OR json_valid(authority)),
  problem TEXT,
  -- Of the installation. After a restore it is another, and the bot answers nobody before a new signature.
  epoch INTEGER NOT NULL,
  signed_at INTEGER,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (kind, state)
) STRICT;

-- One row for one call that the bot has answered. The service tells of each under its own id, and it is taken once.
CREATE TABLE call_ins (
  call_id TEXT PRIMARY KEY NOT NULL CHECK (call_id GLOB 'act_*' AND length(call_id) = 30),
  service_id TEXT NOT NULL UNIQUE,
  bot TEXT NOT NULL,
  space TEXT NOT NULL,
  thread_id TEXT NOT NULL REFERENCES threads,
  run_id TEXT NOT NULL,
  card_id TEXT,
  state TEXT NOT NULL CHECK (state IN ('taken', 'connected', 'done', 'failed', 'unknown')),
  epoch INTEGER NOT NULL,
  number TEXT,
  -- What the caller says of themselves, and what the address book has under that number.
  caller TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(caller)),
  reservation_id TEXT,
  most_micro INTEGER NOT NULL,
  seconds INTEGER,
  cost_micro INTEGER,
  -- It ended in its middle: a lost line, the limit, a pause or a stop.
  is_cut INTEGER NOT NULL DEFAULT 0 CHECK (is_cut IN (0, 1)),
  note TEXT,
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX call_ins_under_way ON call_ins (state) WHERE state IN ('taken', 'connected');
CREATE INDEX call_ins_by_time ON call_ins (created_at);

-- What the bot has promised a caller. `making`: the calendar was asked, and its answer is not written yet.
CREATE TABLE call_promises (
  id TEXT PRIMARY KEY NOT NULL,
  call_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('message', 'call_back', 'appointment', 'move')),
  what TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('making', 'made', 'open', 'unsure', 'undoing', 'undone', 'stays')),
  account_id TEXT,
  -- What it takes to undo it: the event as it was left, and as it was before.
  event TEXT CHECK (event IS NULL OR json_valid(event)),
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX call_promises_by_call ON call_promises (call_id);
