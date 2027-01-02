-- For L21, the round before a real account (CHANGES 1234, R-633): whose word it is that an invitation was accepted, how often
-- one event may start work, and what somebody was before an address book named them.
--
-- The work of a day that events of others have started. The limits count for each space, and for each event as well, which one
-- that was accepted counts for too. `sender` is null where the event says of itself that the owner called it. Every digest is
-- one under the key of this installation. The old digests cannot name a space, event or normalised sender.
ALTER TABLE invited_starts RENAME TO old_invited_starts;
CREATE TABLE invited_starts (
  start TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL,
  space TEXT NOT NULL,
  event TEXT NOT NULL,
  sender TEXT,
  is_open INTEGER NOT NULL CHECK (is_open IN (0, 1)),
  day TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
-- Empty account marks a charge against every space and sender for its original day. Keep no unkeyed digests.
INSERT INTO invited_starts (start, account_id, space, event, sender, is_open, day, created_at)
  SELECT 'legacy:' || rowid, '', '', '', NULL, 1, day, created_at FROM old_invited_starts;
DROP TABLE old_invited_starts;
CREATE INDEX invited_starts_by_day ON invited_starts (day, space);

-- Invitations that were seen under this binding before the owner answered them. Only the same binding may use
-- this evidence of a later answer.
CREATE TABLE open_invitations (
  event TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL,
  seen_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

-- What somebody was who was known already when an address book named them. It holds again once no book does.
ALTER TABLE entities ADD COLUMN origin_before_card TEXT
  CHECK (origin_before_card IN ('owner', 'agent', 'untrusted', 'imported', 'system'));
