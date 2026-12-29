-- On first open the store writes epoch after its migrations. Both rows are permanent. If 0068
-- was already there, every approval has its own number, even if its events have since gone.
-- Otherwise 0068 could have taken a later Undo announcement (even for a preceding approval,
-- through its running maximum). Only the signature transaction announces approval.resolved.
-- Its number must be strictly above the boundary. Without proof, keep the hold.
WITH resolved AS (
  SELECT payload ->> '$.actionId' AS action, min(seq) AS n FROM events
  WHERE type = 'approval.resolved' GROUP BY 1
)
UPDATE approvals AS p SET seq = 0
FROM actions a LEFT JOIN resolved r ON r.action = a.id
WHERE a.id = p.action_id AND a.authorised_by = 'approval:' || p.id
  AND a.tool = 'draft_message' AND a.operation = 'send'
  AND p.decision IN ('once', 'task', 'always') AND p.seq > 0
  AND NOT EXISTS (
    SELECT 1 FROM meta m JOIN meta e ON e.key = 'epoch'
    WHERE m.key = 'migration:68' AND m.rowid < e.rowid
  )
  AND (r.n IS NULL OR r.n <= p.seq);

-- Dispatch will read the corrected approval for drafts still in Undo. Correct the copy made
-- by 0196 for sends already on their way or delivered, leaving the fresh-request cutoff alone.
UPDATE drafts SET context = json_set(drafts.context, '$.acted', 0)
FROM actions a JOIN approvals p ON p.action_id = a.id AND a.authorised_by = 'approval:' || p.id
WHERE drafts.action_id = a.id AND a.tool = 'draft_message' AND a.operation = 'send'
  AND p.decision IN ('once', 'task', 'always') AND p.seq = 0
  AND drafts.state IN ('sent', 'sending') AND drafts.text_blob NOT GLOB 'purged:*';
