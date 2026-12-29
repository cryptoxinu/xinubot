-- Whether Xinu Host still looks for what this use has given (L82). `lost`: it was started again since, and knows it no
-- more. `ending`: the whole work is over, and Xinu Host has not said yet that it forgot. A work that goes on after its end,
-- as with "Go on", begins with nothing held.
ALTER TABLE vault_uses ADD COLUMN held TEXT NOT NULL DEFAULT 'held'
  CHECK (held IN ('held', 'lost', 'ending', 'ended'));
CREATE INDEX vault_uses_by_held ON vault_uses (held) WHERE held <> 'ended';
