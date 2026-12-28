-- Two rows of memory that speak of one thing and may not both hold, by their key or because a reading of the owner's
-- words named one for the other. Neither ends by it: recall gives them together. A row that was replaced since is
-- followed to the one in its place. Ids and a day alone: what they say goes with the rows.
CREATE TABLE fact_rivals (
  older TEXT NOT NULL REFERENCES facts (id) ON DELETE CASCADE,
  newer TEXT NOT NULL REFERENCES facts (id) ON DELETE CASCADE,
  -- The day from which the newer one holds, where the owner said that it does not yet.
  from_day TEXT CHECK (from_day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (older, newer),
  CHECK (older <> newer)
) STRICT;
CREATE INDEX fact_rivals_by_newer ON fact_rivals (newer);
-- What a row took the place of, asked for in every recall.
CREATE INDEX facts_by_next ON facts (superseded_by) WHERE superseded_by IS NOT NULL;
