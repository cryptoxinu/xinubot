-- How far each automation has looked at what starts it (L19b). Names and columns: docs/plan/07-contracts.md, section 2.
CREATE TABLE watches (
  bot TEXT NOT NULL,
  automation TEXT NOT NULL,
  -- Its place in a group of triggers; 0 for one alone.
  member INTEGER NOT NULL,
  -- Who looks: `message:mail`, `tracker`, `bot`.
  source TEXT NOT NULL,
  -- The connection that it looks at.
  account_id TEXT,
  -- Another one each time it is switched on, so that an answer from before that counts no more.
  arming TEXT NOT NULL,
  -- Whatever the source wants back at its next look. None: that one begins with what is there now.
  state TEXT CHECK (state IS NULL OR json_valid(state)),
  -- None: its source says when.
  next_at INTEGER,
  failures INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (bot, automation, member),
  -- A migration that makes `automations` anew has to keep these rows: they go with the row that they belong to.
  FOREIGN KEY (bot, automation) REFERENCES automations (bot, slug) ON DELETE CASCADE
) STRICT;
CREATE INDEX watches_next ON watches (next_at) WHERE next_at IS NOT NULL;
CREATE INDEX watches_by_source ON watches (source);
