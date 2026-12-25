-- What was read stays when a connection is taken away, until the owner has it forgotten. So a message no longer needs the
-- row of its account. Its number is the row id of telegram_messages_fts, which stays as it is.
ALTER TABLE telegram_messages RENAME TO telegram_messages_before;
CREATE TABLE telegram_messages (
  seq INTEGER PRIMARY KEY,
  account_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  sender TEXT NOT NULL,
  chat_title TEXT NOT NULL,
  text TEXT NOT NULL,
  edited_at INTEGER,
  attachment TEXT CHECK (json_valid(attachment)),
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  withheld INTEGER NOT NULL CHECK (withheld IN (0, 1)),
  created_at INTEGER NOT NULL,
  UNIQUE (account_id, chat_id, message_id)
) STRICT;
INSERT INTO telegram_messages SELECT * FROM telegram_messages_before;
DROP TABLE telegram_messages_before;
CREATE INDEX telegram_messages_by_time ON telegram_messages (at);
