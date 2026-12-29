-- How the owner decides is read from the rows that hold their acts (R-695). Here is only what no such row holds, as ids,
-- codes and numbers.
-- What the owner said of one way or of an area, which questions code has asked already, and of an answer in their own words
-- whether the reading found that the other bots may know it.
CREATE TABLE way_marks (
  space TEXT NOT NULL,
  key TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('removed', 'off', 'asked', 'talking', 'talked', 'looked', 'everyday', 'own')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (space, key, state)
) STRICT;
-- That the owner pressed Undo on a card, or took over from a run. The act itself keeps no trace of the press.
CREATE TABLE way_presses (
  ref TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('undo', 'takeover')),
  device_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (ref, kind)
) STRICT;
CREATE INDEX way_presses_by_age ON way_presses (kind, created_at);
-- Which ways a run was given, with their numbers as they were then, for "why did you do it this way?".
CREATE TABLE way_uses (
  run_id TEXT PRIMARY KEY,
  space TEXT NOT NULL,
  ways TEXT NOT NULL CHECK (json_valid(ways)),
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX way_uses_by_age ON way_uses (created_at);
-- How long the owner took to answer a past mail, and whose it was. `ref` is a digest; `took_ms` null: never answered.
CREATE TABLE way_past (
  account_id TEXT NOT NULL,
  ref TEXT NOT NULL,
  space TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  took_ms INTEGER,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, ref)
) STRICT;
CREATE INDEX way_past_by_person ON way_past (space, entity_id, created_at);
