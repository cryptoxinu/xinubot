-- An adding or a removal that the program of the house has not answered yet (L92j). A row stands from before it is asked
-- until it is known how it ended, so that one which broke off is finished or told at the next start. `ref`: the device or
-- the link that is removed; of a forgetting `keys` when the rows of the house have gone already.
CREATE TABLE house_doing (
  id INTEGER PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('add', 'remove', 'forget')),
  ref TEXT,
  created_at INTEGER NOT NULL
) STRICT;
