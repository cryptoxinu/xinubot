-- Which facts a bot has heard from a chat by an order or an earlier yes of the owner (R-543), so that they are shown each
-- once and not at every hand-off. A row that is older than the last word of the owner that something stays counts no more.
CREATE TABLE told_facts (
  thread_id TEXT NOT NULL,
  bot TEXT NOT NULL,
  space TEXT NOT NULL,
  fact_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (thread_id, bot, space, fact_id)
) STRICT;
