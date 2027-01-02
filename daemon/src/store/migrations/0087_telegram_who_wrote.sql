-- L37a. A name cannot say who wrote a message, as anybody can have the owner's. `own`: the owner did, or the bot for them. It
-- says what starts no work, and with the time of the last one that is not whether an answer may still go.
ALTER TABLE telegram_messages ADD COLUMN own INTEGER NOT NULL DEFAULT 0 CHECK (own IN (0, 1));
-- The id of the message that it answers, in the same chat.
ALTER TABLE telegram_messages ADD COLUMN reply_to TEXT;
