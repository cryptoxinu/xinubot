-- R-703, R-704. One opening of an app by the owner. `pub` is the public half of a key that only that app holds, in memory:
-- whoever copies this row can prove nothing with it. A session of an earlier epoch counts for nothing.
CREATE TABLE unlock_sessions (
  id TEXT PRIMARY KEY NOT NULL,
  device_id TEXT NOT NULL REFERENCES devices ON DELETE CASCADE,
  pub TEXT NOT NULL,
  opened_by TEXT NOT NULL CHECK (opened_by IN ('face', 'code', 'pin', 'face_and_pin', 'code_and_pin')),
  epoch INTEGER NOT NULL,
  started_at INTEGER NOT NULL,
  used_at INTEGER NOT NULL,
  ended_at INTEGER,
  why TEXT CHECK (why IN ('closed', 'idle', 'revoked', 'newer', 'locked')),
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX unlock_sessions_open ON unlock_sessions (device_id) WHERE ended_at IS NULL;

-- `proves`: this device has opened a session before, so an order from it without a proof came while its app was closed.
CREATE TABLE unlock_devices (
  device_id TEXT PRIMARY KEY NOT NULL REFERENCES devices ON DELETE CASCADE,
  proves INTEGER NOT NULL CHECK (proves IN (0, 1)),
  code_pub TEXT,
  wrong_pins INTEGER NOT NULL CHECK (wrong_pins >= 0),
  last_wrong_at INTEGER,
  locked_at INTEGER,
  created_at INTEGER NOT NULL
) STRICT;

-- One row or none. `hash` is made with a secret of this installation that no backup holds.
CREATE TABLE owner_pin (
  id INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
  salt TEXT NOT NULL,
  hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

-- What was asked while the app was closed. The words go when the request is decided or its time is over.
CREATE TABLE held_requests (
  id TEXT PRIMARY KEY NOT NULL,
  way TEXT NOT NULL,
  who TEXT NOT NULL,
  address TEXT,
  device_id TEXT,
  bot TEXT NOT NULL,
  space TEXT NOT NULL,
  thread_id TEXT,
  source_message TEXT UNIQUE,
  blocks TEXT NOT NULL CHECK (json_valid(blocks)),
  state TEXT NOT NULL CHECK (state IN ('waiting', 'carried', 'not_me', 'over')),
  until INTEGER NOT NULL,
  decided_by TEXT,
  decided_at INTEGER,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX held_requests_waiting ON held_requests (until) WHERE state = 'waiting';

-- The page "Who tried". Tries that are alike share a row.
CREATE TABLE owner_attempts (
  id TEXT PRIMARY KEY NOT NULL,
  way TEXT NOT NULL,
  kind TEXT NOT NULL,
  who TEXT NOT NULL,
  address TEXT,
  asked TEXT,
  device_id TEXT,
  held_id TEXT,
  done TEXT NOT NULL,
  count INTEGER NOT NULL CHECK (count > 0),
  at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX owner_attempts_at ON owner_attempts (at);

-- "Every Friday mail Mira the report", ordered in the open app: what the routine may do each time without a question. It counts
-- for the plan of `digest` alone and hangs on the key of the device in which it was ordered, as on a signature of it.
CREATE TABLE standing_orders (
  bot TEXT NOT NULL,
  automation TEXT NOT NULL,
  own_id TEXT NOT NULL,
  digest TEXT NOT NULL,
  tool TEXT NOT NULL,
  operation TEXT NOT NULL,
  account TEXT,
  people TEXT NOT NULL CHECK (json_valid(people)),
  key_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  revoked_at INTEGER,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (bot, automation) REFERENCES automations (bot, slug) ON DELETE CASCADE
) STRICT;
CREATE INDEX standing_orders_routine ON standing_orders (bot, automation) WHERE revoked_at IS NULL;

CREATE TABLE blocked_ways (
  way TEXT NOT NULL,
  address TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (way, address)
) STRICT;

-- `session:<id>` or `held:<id>`: the owner proved that this order is theirs. `closed:<way>`: it came while the app was closed.
-- Nothing: it came from a device that has never opened a session.
ALTER TABLE messages ADD COLUMN proof TEXT;
