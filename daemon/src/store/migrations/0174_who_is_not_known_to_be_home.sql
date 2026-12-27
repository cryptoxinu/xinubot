-- "Unknown": the last word of this phone is older than 30 days (R-485). In doubt nobody has left.
CREATE TABLE house_presence_new (
  id INTEGER PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices ON DELETE CASCADE,
  state TEXT NOT NULL CHECK (state IN ('home', 'away', 'unknown')),
  at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
INSERT INTO house_presence_new SELECT id, device_id, state, at, created_at FROM house_presence;
DROP TABLE house_presence;
ALTER TABLE house_presence_new RENAME TO house_presence;
CREATE INDEX house_presence_by_device ON house_presence (device_id, at);
