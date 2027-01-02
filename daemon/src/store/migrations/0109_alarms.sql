-- R-641: a reminder that sounds as a real alarm. One row a firing names the one phone that may set it, and is written before
-- that phone is asked. Until the phone has said that the alarm is set, the usual reminder stands on every device.
CREATE TABLE alarms (
  firing_id TEXT PRIMARY KEY NOT NULL,
  -- The number of the last command about it. Each phone has one row of numbers that only rises, and a cancellation takes one
  -- too, so an older command or answer that comes late is known as one. The highest is kept in `meta`, after the alarm too.
  command INTEGER NOT NULL CHECK (command > 0),
  device_id TEXT NOT NULL REFERENCES devices ON DELETE CASCADE,
  state TEXT NOT NULL CHECK (state IN ('reserved', 'asked', 'set', 'refused', 'unknown', 'rang', 'stopped', 'gone')),
  -- When the state was written.
  at INTEGER NOT NULL,
  -- The words and the time that it stands for, as in `held_firings`. It is a digest and says nothing about which is newer.
  rev TEXT NOT NULL,
  due_at INTEGER NOT NULL,
  -- 0: it is to go from the phone, and has not yet while the state is not `gone`.
  is_wanted INTEGER NOT NULL CHECK (is_wanted IN (0, 1)),
  -- The newest number that went out to the phone, or 0. Only then can anything stand there.
  sent INTEGER NOT NULL CHECK (sent >= 0),
  -- Why the phone did not set it, as a word of a fixed list, and how often it was tried.
  reason TEXT,
  tries INTEGER NOT NULL CHECK (tries >= 0),
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX alarms_of_device ON alarms (device_id, state);
