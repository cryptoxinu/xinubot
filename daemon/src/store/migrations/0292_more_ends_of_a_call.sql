-- Two more ends of a call (R-697): it was cut off in its middle, or a machine took a message. The table is made anew, as a
-- CHECK cannot be changed, and all that 0110 gave it stands here again: every row in its place, the indexes, and the trigger
-- by which a call is dialled once.

CREATE TABLE calls_next (
  action_id TEXT PRIMARY KEY NOT NULL CHECK (action_id GLOB 'act_*' AND length(action_id) = 30),
  space TEXT NOT NULL,
  bot TEXT NOT NULL,
  run_id TEXT NOT NULL,
  thread_id TEXT NOT NULL REFERENCES threads,
  card_id TEXT,
  state TEXT NOT NULL CHECK (state IN (
    'preparing', 'offered', 'signed', 'checked', 'dialling', 'connected', 'done', 'failed', 'unknown', 'closed')),
  -- Of the installation when the sheet was made. After a restore it is another, and nothing of before is dialled.
  epoch INTEGER NOT NULL,
  -- What the bot asked for, and what code has proved of it.
  request TEXT NOT NULL CHECK (json_valid(request)),
  sheet TEXT CHECK (sheet IS NULL OR json_valid(sheet)),
  authority TEXT CHECK (authority IS NULL OR json_valid(authority)),
  -- Each look-up, before the sheet and before dialling: its kind, where, when, and the digest of the facts it found.
  looked TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(looked)),
  signed_at INTEGER,
  -- The mark that uses up the signature. It is on the disk before the line is asked to dial.
  dialling_at INTEGER,
  service_id TEXT,
  reservation_id TEXT,
  outcome TEXT CHECK (outcome IN (
    'done', 'cut', 'voicemail', 'busy', 'no_answer', 'failed', 'not_called', 'closed', 'unknown')),
  seconds INTEGER,
  cost_micro INTEGER,
  look_ups INTEGER NOT NULL DEFAULT 0,
  look_ups_micro INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
INSERT INTO calls_next (rowid, action_id, space, bot, run_id, thread_id, card_id, state, epoch, request, sheet,
  authority, looked, signed_at, dialling_at, service_id, reservation_id, outcome, seconds, cost_micro, look_ups,
  look_ups_micro, note, labels, created_at, updated_at)
SELECT rowid, action_id, space, bot, run_id, thread_id, card_id, state, epoch, request, sheet, authority, looked,
  signed_at, dialling_at, service_id, reservation_id, outcome, seconds, cost_micro, look_ups, look_ups_micro, note,
  labels, created_at, updated_at
FROM calls ORDER BY rowid;
DROP TABLE calls;
ALTER TABLE calls_next RENAME TO calls;
CREATE INDEX calls_under_way ON calls (state) WHERE state IN ('signed', 'checked', 'dialling', 'connected');
CREATE INDEX calls_by_thread ON calls (thread_id);
-- Whatever the code above it does: a call that was dialled is never one that can be dialled.
CREATE TRIGGER calls_dialled_once BEFORE UPDATE OF state, dialling_at ON calls
WHEN OLD.dialling_at IS NOT NULL
  AND (NEW.dialling_at IS NOT OLD.dialling_at OR NEW.state IN ('preparing', 'offered', 'signed', 'checked'))
BEGIN
  SELECT RAISE(ABORT, 'this call was dialled');
END;
