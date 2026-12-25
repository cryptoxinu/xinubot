-- Who let a device in, so that whatever came in through a stranger's device goes with it (R-333).
-- Names: docs/plan/07-contracts.md, section 2.
-- The device that signed the offer. Null: paired at Xinu Host.
ALTER TABLE devices ADD COLUMN let_in_by TEXT;
-- 32 random bytes that the device gave after its pairing. With them a restored daemon proves that it is the same one.
ALTER TABLE devices ADD COLUMN continuity TEXT;
-- When the owner said that this device was never theirs. What it wrote is not told to a model as the owner's words.
ALTER TABLE devices ADD COLUMN disowned_at INTEGER;
-- When it was settled that this device is the owner's. Null for one that another device let in: nobody has said so yet.
ALTER TABLE devices ADD COLUMN vouched_at INTEGER;
-- Whether what it says and signs is the word of the owner. One that was paired at Xinu Host has it from the first moment.
ALTER TABLE devices ADD COLUMN is_owners INTEGER NOT NULL
  GENERATED ALWAYS AS (disowned_at IS NULL AND (let_in_by IS NULL OR vouched_at IS NOT NULL)) VIRTUAL;

-- Each change of a rule, with the row that it replaced: what a stranger's device changed goes back to what the owner had
-- signed, with that signature (R-333).
CREATE TABLE rule_changes (
  n INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('thing_setting', 'text_rule', 'limit', 'provider_entry', 'bot_permission', 'denial')),
  key TEXT NOT NULL,
  -- The whole row as it was. Null: there was none.
  before TEXT CHECK (json_valid(before)),
  -- The new value. Null: the change took the rule away.
  after TEXT CHECK (json_valid(after)),
  device_id TEXT NOT NULL,
  loosens INTEGER NOT NULL CHECK (loosens IN (0, 1)),
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX rule_changes_key ON rule_changes (kind, key, n);

-- What a device did while the owner was still asked about it and no code takes back, so that the card can say it (R-530).
-- The route and an id or a name, never what was said. It goes with the answer to the question.
CREATE TABLE device_deeds (
  n INTEGER PRIMARY KEY,
  device_id TEXT NOT NULL,
  route TEXT NOT NULL,
  -- Which thing it was. Empty where the route is about one alone.
  what TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (device_id, route, what)
) STRICT;

-- Who made the change of a model, so that "This was not me" can take it back.
ALTER TABLE model_changes ADD COLUMN device_id TEXT;
