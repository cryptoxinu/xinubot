-- What each bot got with each version of Xinu Bot (R-567), for the page of the updates and for its Undo. `state`: given,
-- skipped (tried again at the next start) or taken_back. `change_id`: what was written at once, null when nothing was.
CREATE TABLE shipped_updates (
  bot TEXT NOT NULL,
  version TEXT NOT NULL,
  state TEXT NOT NULL,
  change_id TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (bot, version)
) STRICT;
