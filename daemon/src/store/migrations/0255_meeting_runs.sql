-- An end that the owner asked for on another device than the Mac that listens. It stands here until that Mac has said
-- itself that the meeting is over, so that a line that broke in between loses nothing (W8).
ALTER TABLE meetings ADD COLUMN stop_asked_at INTEGER;

-- Which runs had to do with a meeting: those that were told to write its notes, and those that have read what was said
-- there. What such a run has said in a talk goes with the meeting when the owner deletes that.
CREATE TABLE meeting_runs (
  meeting_id TEXT NOT NULL REFERENCES meetings (id) ON DELETE CASCADE,
  run_id TEXT NOT NULL,
  -- It was told to write the notes of this one, and of no other.
  is_order INTEGER NOT NULL CHECK (is_order IN (0, 1)),
  -- They are written since.
  is_done INTEGER NOT NULL CHECK (is_done IN (0, 1)),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (meeting_id, run_id)
) STRICT;
CREATE INDEX meeting_runs_by_run ON meeting_runs (run_id);
