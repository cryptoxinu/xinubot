-- What a phone of the owner says of itself: home or away, and since when. Where that is stays on the phone (R-485).
CREATE TABLE house_presence (
  id INTEGER PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices ON DELETE CASCADE,
  state TEXT NOT NULL CHECK (state IN ('home', 'away')),
  at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX house_presence_by_device ON house_presence (device_id, at);
