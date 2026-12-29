-- L37a. A message that was purged keeps its row, so that it is known and does not come again. `purged` says so by itself.
ALTER TABLE telegram_messages ADD COLUMN purged INTEGER NOT NULL DEFAULT 0 CHECK (purged IN (0, 1));
-- Until now an empty name of the chat said it. A chat without a name is kept under its number.
UPDATE telegram_messages SET purged = 1 WHERE chat_title = '';
