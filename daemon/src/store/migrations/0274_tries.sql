-- Which mails, messages and files were found odd and noted on "Who tried" already, so that reading one again is no other try.
CREATE TABLE noted_tries (
  -- The way, the account, and the message or file by the ids of its service.
  ref TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL,
  attempt_id TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX noted_tries_at ON noted_tries (created_at);
CREATE INDEX noted_tries_attempt ON noted_tries (attempt_id);
