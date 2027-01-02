-- Keep addresses only while waiting, so a purge can also cancel older mail.
ALTER TABLE extracted_items ADD COLUMN pending_handles TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(pending_handles));
-- The previous holders of the lease, at most two. listed_by still names the current one.
ALTER TABLE extracted_items ADD COLUMN previous_firings TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(previous_firings));

-- A proved mail has one sender. Only the newest contact per address survives, so a meeting's
-- full guest list cannot be recovered, even if some guests still point to the meeting.
UPDATE extracted_items AS i SET pending_handles = (
  SELECT CASE WHEN count(*) = 1 THEN json_group_array(c.address) ELSE '[]' END
  FROM contact_times c WHERE c.space = i.space AND c.account_id = i.account_id
    AND c.kind = i.kind AND c.ref = i.ref AND c.at = i.at
) WHERE i.state = 'open' AND i.kind = 'mail';
UPDATE extracted_items SET state = 'failed' WHERE state = 'open' AND pending_handles = '[]';

-- Repeating a step need not change a value, its source, or the revision seen by the owner.
ALTER TABLE record_history ADD COLUMN step_confirmed_at INTEGER;
