-- The house (L92a). Names: docs/plan/07-contracts.md, section 2. All of it goes with a device or with the house.

-- One house for an installation. `marks`: the networks that the owner has called home, two at most.
CREATE TABLE house (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  name TEXT NOT NULL,
  place_label TEXT,
  lat_tenths INTEGER,
  lon_tenths INTEGER,
  tz TEXT,
  marks TEXT NOT NULL CHECK (json_valid(marks)),
  keeper TEXT,
  first_added_at INTEGER,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE house_rooms (
  id TEXT PRIMARY KEY CHECK (id GLOB 'rm_*'),
  name TEXT NOT NULL,
  ord INTEGER NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

-- What several devices hang on: a bridge, a hub, and our Matter fabric. Its key is at the helper, by name.
CREATE TABLE house_links (
  id TEXT PRIMARY KEY CHECK (id GLOB 'hl_*'),
  driver TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('bridge', 'hub', 'fabric')),
  name TEXT NOT NULL,
  reach TEXT NOT NULL CHECK (reach IN ('ok', 'no_answer', 'sleeping', 'away', 'unconfirmed')),
  reach_since INTEGER NOT NULL,
  added_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

-- A thing the owner can point at.
CREATE TABLE house_devices (
  id TEXT PRIMARY KEY CHECK (id GLOB 'dev_*'),
  link_id TEXT REFERENCES house_links ON DELETE CASCADE,
  account_id TEXT,
  driver TEXT NOT NULL,
  maker TEXT,
  model TEXT,
  room_id TEXT REFERENCES house_rooms ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK (
    kind IN (
      'light', 'plug', 'switch', 'lock', 'garage', 'gate', 'thermostat', 'blind', 'speaker', 'fan',
      'vacuum', 'sensor', 'camera', 'alarm', 'valve', 'cooker', 'heater', 'siren', 'other'
    )
  ),
  reach TEXT NOT NULL CHECK (reach IN ('ok', 'no_answer', 'sleeping', 'away', 'unconfirmed')),
  reach_since INTEGER NOT NULL,
  added_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX house_devices_by_link ON house_devices (link_id);

-- What acts alone: each gang of a double switch, each lamp behind a bridge. A tile is a part.
CREATE TABLE house_parts (
  id TEXT PRIMARY KEY CHECK (id GLOB 'prt_*'),
  device_id TEXT NOT NULL REFERENCES house_devices ON DELETE CASCADE,
  name TEXT NOT NULL,
  name_by TEXT NOT NULL CHECK (name_by IN ('device', 'owner')),
  runs TEXT,
  kind TEXT NOT NULL CHECK (
    kind IN (
      'light', 'plug', 'switch', 'lock', 'garage', 'gate', 'thermostat', 'blind', 'speaker', 'fan',
      'vacuum', 'sensor', 'camera', 'alarm', 'valve', 'cooker', 'heater', 'siren', 'other'
    )
  ),
  abilities TEXT NOT NULL CHECK (json_valid(abilities)),
  tells INTEGER NOT NULL CHECK (tells IN (0, 1)),
  class_floor TEXT CHECK (class_floor IN ('guarded')),
  choice TEXT NOT NULL CHECK (choice IN ('ask', 'always', 'never')),
  choice_body TEXT CHECK (json_valid(choice_body)),
  limits TEXT NOT NULL CHECK (json_valid(limits)),
  leave_alone INTEGER NOT NULL CHECK (leave_alone IN (0, 1)),
  ord INTEGER NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX house_parts_by_device ON house_parts (device_id);

CREATE TABLE house_groups (
  id TEXT PRIMARY KEY CHECK (id GLOB 'grp_*'),
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('group', 'scene')),
  members TEXT NOT NULL CHECK (json_valid(members)),
  created_at INTEGER NOT NULL
) STRICT;

-- What the owner has called a thing and code has understood, so that the same words never ask again.
CREATE TABLE house_names (
  alias TEXT PRIMARY KEY NOT NULL,
  part_id TEXT REFERENCES house_parts ON DELETE CASCADE,
  group_id TEXT REFERENCES house_groups ON DELETE CASCADE,
  uses INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  CHECK ((part_id IS NULL) <> (group_id IS NULL))
) STRICT;

-- What was heard and is not added. The key is what the thing announces of itself, never its address.
CREATE TABLE house_seen (
  key TEXT PRIMARY KEY NOT NULL,
  first_at INTEGER NOT NULL,
  is_new INTEGER NOT NULL CHECK (is_new IN (0, 1)),
  not_mine INTEGER NOT NULL CHECK (not_mine IN (0, 1)),
  created_at INTEGER NOT NULL
) STRICT;

-- The last value of each ability, with its age and who said it.
CREATE TABLE house_state (
  part_id TEXT NOT NULL REFERENCES house_parts ON DELETE CASCADE,
  ability TEXT NOT NULL CHECK (
    ability IN (
      'power', 'level', 'colour', 'white', 'target', 'mode', 'lock', 'cover',
      'sensor', 'media', 'vacuum', 'energy', 'camera'
    )
  ),
  value TEXT NOT NULL CHECK (json_valid(value)),
  at INTEGER NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('told', 'read', 'set', 'assumed')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (part_id, ability)
) STRICT;

-- Every change with its cause, for 30 days; then the days as counts.
CREATE TABLE house_log (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  part_id TEXT NOT NULL REFERENCES house_parts ON DELETE CASCADE,
  ability TEXT NOT NULL CHECK (
    ability IN (
      'power', 'level', 'colour', 'white', 'target', 'mode', 'lock', 'cover',
      'sensor', 'media', 'vacuum', 'energy', 'camera'
    )
  ),
  value_from TEXT CHECK (json_valid(value_from)),
  value_to TEXT NOT NULL CHECK (json_valid(value_to)),
  cause TEXT NOT NULL,
  t_tap INTEGER,
  t_in INTEGER,
  t_out INTEGER,
  t_ack INTEGER,
  result TEXT NOT NULL CHECK (result IN ('told', 'sent', 'confirmed', 'no_answer', 'refused', 'replaced', 'failed')),
  -- Turns of the same minute before this one that have no row of their own.
  left_out INTEGER,
  -- The card that says what came of it. No foreign key: a card can go first, and its table is made anew now and then.
  card_id TEXT,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX house_log_by_part ON house_log (part_id, at);
CREATE INDEX house_log_by_time ON house_log (at);
CREATE INDEX house_log_by_card ON house_log (card_id) WHERE card_id IS NOT NULL;

CREATE TABLE house_days (
  part_id TEXT NOT NULL REFERENCES house_parts ON DELETE CASCADE,
  day TEXT NOT NULL,
  counts TEXT NOT NULL CHECK (json_valid(counts)),
  meter_sum INTEGER,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (part_id, day)
) STRICT;

-- A card of the kind `house`. The list of the kinds is a check of the table, so the table is made again with it,
-- from the table as 0011 leaves it. Whoever renumbers this file compares the two: `migration.test.ts`.
CREATE TABLE cards_next (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'crd_*' AND length(id) = 30),
  thread_id TEXT NOT NULL REFERENCES threads,
  run_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN (
    'text', 'question', 'draft', 'approval', 'file', 'progress', 'table', 'trip', 'digest', 'challenge',
    'sign_in', 'proposal', 'grant_renewal', 'notice', 'model_picker', 'view', 'house')),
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
INSERT INTO cards_next (id, thread_id, run_id, kind, state, body, created_by, action_id, labels, fallback, resolved_by,
    resolved_at, created_at)
  SELECT id, thread_id, run_id, kind, state, body, created_by, action_id, labels, fallback, resolved_by,
    resolved_at, created_at
  FROM cards ORDER BY rowid;
DROP TABLE cards;
ALTER TABLE cards_next RENAME TO cards;
CREATE INDEX cards_by_thread ON cards (thread_id);
CREATE INDEX cards_open ON cards (state) WHERE state = 'open';
CREATE INDEX cards_by_action ON cards (action_id) WHERE action_id IS NOT NULL;
CREATE INDEX cards_by_kind ON cards (kind, created_at);
CREATE INDEX cards_by_run ON cards (run_id) WHERE run_id IS NOT NULL;

-- SQLite drops the trigger of the views with the old table (0011).
CREATE TRIGGER views_of_card AFTER DELETE ON cards BEGIN
  DELETE FROM views WHERE card_id = OLD.id AND kept_at IS NULL;
END;
