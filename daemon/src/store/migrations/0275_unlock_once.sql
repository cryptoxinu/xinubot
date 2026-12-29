-- R-703, R-704, R-708. One opening of an app by the owner. `pub` is the public half of a key that only that app holds, in
-- memory: whoever copies this row can prove nothing with it. The app drops the key when it closes, so a row has no end of its
-- own. One of an earlier epoch counts for nothing.
CREATE TABLE unlock_sessions (
  id TEXT PRIMARY KEY NOT NULL,
  device_id TEXT NOT NULL REFERENCES devices ON DELETE CASCADE,
  pub TEXT NOT NULL,
  epoch INTEGER NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX unlock_sessions_device ON unlock_sessions (device_id);

-- `proves`: this device has opened a session before, so an order from it without a proof came while its app was closed.
-- After ten wrong PINs the PIN rests there until the owner opens the app with their face or finger.
CREATE TABLE unlock_devices (
  device_id TEXT PRIMARY KEY NOT NULL REFERENCES devices ON DELETE CASCADE,
  proves INTEGER NOT NULL CHECK (proves IN (0, 1)),
  wrong_pins INTEGER NOT NULL CHECK (wrong_pins >= 0),
  last_wrong_at INTEGER,
  created_at INTEGER NOT NULL
) STRICT;

-- One row or none. `hash` is made with a secret of this installation that no backup holds.
CREATE TABLE owner_pin (
  id INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
  salt TEXT NOT NULL,
  hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

-- The page "Who tried". Tries that are alike share a row.
CREATE TABLE owner_attempts (
  id TEXT PRIMARY KEY NOT NULL,
  way TEXT NOT NULL,
  kind TEXT NOT NULL,
  who TEXT NOT NULL,
  address TEXT,
  asked TEXT,
  device_id TEXT,
  message_id TEXT,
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
  -- The site, the sum, the packages and the bot that it is told to, where the order names one. Anything else asks.
  only_this TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(only_this)),
  key_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  revoked_at INTEGER,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (bot, automation) REFERENCES automations (bot, slug) ON DELETE CASCADE
) STRICT;
CREATE INDEX standing_orders_routine ON standing_orders (bot, automation) WHERE revoked_at IS NULL;

-- Whom the owner has blocked, as a digest with the key of this database: it is only ever compared, so a purge of whoever it
-- was finds no address here, and the block holds on.
CREATE TABLE blocked_ways (
  way TEXT NOT NULL,
  digest TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (way, digest)
) STRICT;

-- `session:<id>`: the owner proved that this order is theirs. `closed:<way>`: it came while the app was closed. Then
-- `held:<id>:<way>`: they said in that session that it was them; `denied:<way>`: that it was not; `over:<way>`: its talk was put away.
-- Nothing: it came from a device that has never opened a session.
ALTER TABLE messages ADD COLUMN proof TEXT;

-- What waits for the owner because it was asked while their app was closed, however long ago.
CREATE INDEX actions_while_closed ON actions (run_id) WHERE decision LIKE '%"while_closed"%';
-- What was done by one message of the owner, in whatever work, and where the owner had something done before.
CREATE INDEX actions_by_order ON actions (facts ->> '$.own.message') WHERE facts ->> '$.own.message' IS NOT NULL;
CREATE INDEX actions_by_site ON actions (target ->> '$.origin') WHERE target ->> '$.origin' IS NOT NULL;
