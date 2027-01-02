-- Bots working together (L14). How a run came from another one: a question to a bot, a child, a hand-off, or the news of
-- one that ended after its parent (`result` of a child, `report` of a task). `link_step` is the step that began it, so that one step never begins two.
ALTER TABLE runs ADD COLUMN link TEXT CHECK (link IN ('consult', 'spawn', 'handoff', 'result', 'report'));
ALTER TABLE runs ADD COLUMN link_step TEXT;
-- The tools that it may use, fixed when it was made. Empty: those of its bot.
ALTER TABLE runs ADD COLUMN link_tools TEXT CHECK (link_tools IS NULL OR json_valid(link_tools));
ALTER TABLE runs ADD COLUMN tier TEXT CHECK (tier IN ('background', 'primary'));
-- What the owner asked for, as every send for it names it: `msg:<id>` or `occ:<id>`.
ALTER TABLE runs ADD COLUMN request_ref TEXT;
-- Who tells the run above of its end: the call that waits for it, or an input of its own.
ALTER TABLE runs ADD COLUMN answers TEXT CHECK (answers IN ('call', 'input'));
CREATE UNIQUE INDEX runs_by_link_step ON runs (link_step) WHERE link_step IS NOT NULL;
CREATE INDEX tasks_by_time ON tasks (created_at, id);
-- Since when the owner keeps things from a bot (R-543): the moment alone, and none of their words. An empty `bot` is every
-- one, an empty `thread_id` is every chat of the space.
CREATE TABLE kept_back (
  space TEXT NOT NULL,
  bot TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (space, bot, thread_id)
) STRICT;
