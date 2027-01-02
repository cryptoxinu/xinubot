-- The deadline and the service's call id are committed together before Answer.
-- A call left by an older build is due to be hung up immediately.
ALTER TABLE call_ins ADD COLUMN ends_at INTEGER NOT NULL DEFAULT 0;
