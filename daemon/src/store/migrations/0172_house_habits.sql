-- What the owner does by hand at the same time of day and was offered as a routine (R-484), once for each thing and act.
-- `warmth` is whatever a thermostat is set to: "Do not offer again" ends the subject and not one number of it.
CREATE TABLE house_habits (
  part_id TEXT NOT NULL REFERENCES house_parts ON DELETE CASCADE,
  act TEXT NOT NULL CHECK (act IN ('on', 'off', 'open', 'closed', 'warmth')),
  offered_at INTEGER NOT NULL,
  -- "Do not offer again". It stands here and not with the proposal, so that no purge and no restore asks anew.
  refused_at INTEGER,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (part_id, act)
) STRICT;
