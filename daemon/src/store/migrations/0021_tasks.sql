-- 1: other people's words gave this value (R-529). It lies beside the one in force until the owner says "Use this one".
-- 0: it was taken so, and an Undo offers it again.
ALTER TABLE vault_versions ADD COLUMN offered INTEGER CHECK (offered IN (0, 1));

-- Tasks the owner teaches: which of their sentences were handled and where they went, and what each run made of a task.
-- Rules: docs/plan/lanes/L89-taught-tasks.md.

-- One row for each statement that has a home, by its place in the message: so a sentence teaches once, however often it
-- is read. It holds no word: `task` is the id of the task, and not the name of its folder. `wish`: what a question on a card
-- is about, until it is answered.
CREATE TABLE taught (
  message_id TEXT NOT NULL,
  from_at INTEGER NOT NULL CHECK (from_at >= 0),
  to_at INTEGER NOT NULL,
  home TEXT NOT NULL CHECK (home IN (
    'task', 'task_rule', 'bot_rule', 'all_bots_rule', 'memory', 'vault', 'routine')),
  task TEXT,
  state TEXT NOT NULL CHECK (state IN ('open', 'asked', 'done', 'left')),
  card_id TEXT,
  wish TEXT CHECK (json_valid(wish)),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (message_id, from_at),
  CHECK (to_at > from_at),
  CHECK (state <> 'asked' OR card_id IS NOT NULL)
) STRICT;
CREATE INDEX taught_open ON taught (state, created_at) WHERE state IN ('open', 'asked');
CREATE TRIGGER messages_taught AFTER DELETE ON messages
BEGIN DELETE FROM taught WHERE message_id = OLD.id; END;

CREATE TABLE task_runs (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'trn_*' AND length(id) = 30),
  run_id TEXT NOT NULL REFERENCES runs,
  bot TEXT NOT NULL,
  task TEXT NOT NULL,
  version TEXT NOT NULL,
  rev INTEGER NOT NULL CHECK (rev >= 1),
  plan TEXT NOT NULL CHECK (json_valid(plan)),
  end TEXT CHECK (end IN ('done', 'partly', 'needs_you', 'stopped', 'failed')),
  ended_at INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE (run_id, task),
  CHECK ((end IS NULL) = (ended_at IS NULL))
) STRICT;
CREATE INDEX task_runs_by_task ON task_runs (bot, task, created_at);
