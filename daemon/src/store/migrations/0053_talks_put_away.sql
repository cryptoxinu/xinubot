-- A talk that is put away has `archived_at`. One that is pinned stands above the others, and one that sleeps comes back by
-- itself at `asleep_until`. A talk that is put away does neither.
ALTER TABLE threads ADD COLUMN pinned_at INTEGER CHECK (pinned_at IS NULL OR archived_at IS NULL);
ALTER TABLE threads ADD COLUMN asleep_until INTEGER CHECK (asleep_until IS NULL OR archived_at IS NULL);
CREATE INDEX threads_asleep ON threads (asleep_until) WHERE asleep_until IS NOT NULL;
