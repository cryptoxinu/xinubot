-- A stop is pending until the helper confirms it. A starting agent has yet to receive its input.
ALTER TABLE desk_jobs DROP COLUMN is_told;
ALTER TABLE desk_jobs ADD COLUMN stop_requested TEXT CHECK (stop_requested IN ('stopped', 'paused', 'input_failed'));
-- Cleared in the same transaction that moves a job to the next guest.
ALTER TABLE desk_jobs ADD COLUMN can_retry INTEGER NOT NULL DEFAULT 0 CHECK (can_retry IN (0, 1));
