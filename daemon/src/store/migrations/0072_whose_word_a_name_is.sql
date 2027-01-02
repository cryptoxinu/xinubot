-- For L21, its second look (CHANGES 1211, R-633): what a forgotten address book has said of somebody, and how many
-- invitations have started work today over all automations.
--
-- How each address book calls this person, by its account. When one is forgotten, the name that only it had goes with it, and
-- the one of another book takes its place.
ALTER TABLE entities ADD COLUMN card_names TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(card_names));

-- Work that an invitation has started which the owner has not answered. The limits of a day hold for all automations
-- together, so they are counted in the transaction that starts it. Only digests stand here: of what started, and of who sent it.
CREATE TABLE invited_starts (
  start TEXT PRIMARY KEY NOT NULL,
  day TEXT NOT NULL,
  sender TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX invited_starts_by_day ON invited_starts (day);
