-- Holding and releasing Undo both announce "approved" again. Replace even the numbers already
-- assigned by 0192 with the event boundary saved at the signature. A missing signature cannot
-- settle a hold. Keep the discard and its separate cutoff for later requests as they are.
UPDATE drafts SET context = json_set(drafts.context, '$.acted', coalesce(p.seq, 0))
FROM actions a LEFT JOIN approvals p
  ON p.action_id = a.id AND a.authorised_by = 'approval:' || p.id
  AND p.decision IN ('once', 'task', 'always') AND p.seq > 0
WHERE drafts.action_id = a.id AND a.tool = 'draft_message' AND a.operation = 'send'
  AND a.authorised_by GLOB 'approval:*'
  AND drafts.state IN ('sent', 'sending') AND drafts.text_blob NOT GLOB 'purged:*';
