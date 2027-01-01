-- The notes of a meeting (W8): what was said there, line by line as the owner's Mac has written it down, and what a bot
-- has made of it. No sound is in here. It stays on that Mac, and there only until its words are written down.
CREATE TABLE meetings (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'mtg_*' AND length(id) = 30),
  -- The talk that the notes belong to. They go with it.
  thread_id TEXT NOT NULL,
  -- The Mac that listens.
  device_id TEXT NOT NULL,
  bot TEXT NOT NULL,
  space TEXT NOT NULL,
  -- Empty until somebody has given it a name.
  title TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('taking', 'ended', 'written')),
  sound TEXT NOT NULL CHECK (sound IN ('microphone', 'both')),
  notes TEXT CHECK (notes IS NULL OR json_valid(notes)),
  -- How many lines there were when the bot was last told to write the notes, so that late ones make it look again.
  told INTEGER NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX meetings_by_thread ON meetings (thread_id);
CREATE INDEX meetings_open ON meetings (device_id) WHERE state = 'taking';

CREATE TABLE meeting_lines (
  meeting_id TEXT NOT NULL REFERENCES meetings (id) ON DELETE CASCADE,
  -- Counted by the Mac from 1, so that a line that is sent twice is there once.
  n INTEGER NOT NULL CHECK (n >= 1),
  -- Milliseconds since the meeting began.
  at INTEGER NOT NULL CHECK (at >= 0),
  -- What the microphone heard, or what the Mac itself played.
  who TEXT NOT NULL CHECK (who IN ('room', 'mac')),
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (meeting_id, n)
) STRICT;
