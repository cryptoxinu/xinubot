-- What a bot has learnt of screens from what the owner kept (R-419): the wish that a view came from. The form is read
-- from the view itself, so an example is gone with it. Names: docs/plan/07-contracts.md, section 2.
CREATE TABLE view_examples (
  view_id TEXT PRIMARY KEY NOT NULL REFERENCES views ON DELETE CASCADE,
  bot TEXT NOT NULL,
  -- The message with the wish, so that it goes when the message does.
  message_id TEXT NOT NULL,
  wish TEXT NOT NULL,
  worth INTEGER NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX view_examples_by_bot ON view_examples (bot, created_at);
