-- Automatic chooses the model by the task (R-563). Which model gave an answer and why, for the quiet line under it:
-- { provider, model, profile?, name, strength?, line?, offer? }. `line` only when Automatic chose.
ALTER TABLE messages ADD COLUMN answered_by TEXT CHECK (answered_by IS NULL OR json_valid(answered_by));

-- That a bot asked for a strong model for a part of the work. `tier` is `primary` then.
ALTER TABLE runs ADD COLUMN strength TEXT CHECK (strength IN ('strong'));

-- What the owner lets Automatic do, in one row. Without it the presets hold.
CREATE TABLE model_bounds (
  id INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
  -- Ids of families that it may not take.
  families_off TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(families_off)),
  -- The company that is asked before the others.
  ask_first TEXT,
  -- From this spending of a day on only small models and plans. Null: a share of the limit of the day.
  careful_from_micro INTEGER CHECK (careful_from_micro >= 0),
  -- The day for which the owner lifted that.
  strong_day TEXT,
  -- Which devices changed it last, and how it stood before each: more than one only while the owner is asked about them.
  changes TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(changes)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
