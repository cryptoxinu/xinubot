-- What goes out to a phone (L09b): one row for each device and each thing it is told of. It holds ids alone; the words
-- are read where they stand when it goes out, so nothing is said of a card that has its answer or of what was purged.
CREATE TABLE pushes (
  -- Also the id under which Apple knows the request.
  id TEXT PRIMARY KEY NOT NULL,
  device_id TEXT NOT NULL REFERENCES devices,
  -- `card:<id>`, `run:<id>`, or `device:<id>:<enrolled or revoked>`.
  subject TEXT NOT NULL,
  -- A device shows one notice under each of these: the card, or the thread of an answer.
  notice_id TEXT NOT NULL,
  thread_id TEXT,
  level TEXT NOT NULL CHECK (level IN ('passive', 'active', 'time_sensitive')),
  -- `sending` is written before Apple is asked, and one whose end nobody knows counts as sent. `ended`: it needs no
  -- telling any more. `refused`: Apple does not take it, however often it is sent.
  state TEXT NOT NULL CHECK (state IN ('waiting', 'sending', 'sent', 'taken_back', 'ended', 'refused')),
  reason TEXT,
  tries INTEGER NOT NULL DEFAULT 0,
  due_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  sent_at INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE (device_id, subject)
) STRICT;
CREATE INDEX pushes_waiting ON pushes (due_at) WHERE state = 'waiting';
CREATE INDEX pushes_by_subject ON pushes (subject);
CREATE INDEX pushes_by_thread ON pushes (thread_id) WHERE thread_id IS NOT NULL;
