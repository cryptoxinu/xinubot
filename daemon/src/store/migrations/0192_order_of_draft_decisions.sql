-- 0177 put the same event number on every earlier edit and discard. Keep that boundary for later
-- requests, but compare a discard with a Send by the tap itself, not by creation or delivery.
WITH discarded AS (
  SELECT payload ->> '$.draftId' AS draft, max(seq) AS n FROM events
  WHERE type = 'draft.changed' AND payload ->> '$.state' = 'discarded'
  GROUP BY 1
)
UPDATE drafts SET context = json_set(context, '$.heldThrough', context ->> '$.acted', '$.acted', discarded.n)
FROM discarded
WHERE drafts.id = discarded.draft AND drafts.state = 'discarded'
  AND context ->> '$.acted' IS NOT NULL;

-- The old editor left untouched true when the owner approved the original text. Include those
-- decisions too. A grant, or a send with no surviving proof of approval, cannot lift a hold.
WITH approved AS (
  SELECT payload ->> '$.actionId' AS action, min(seq) AS n FROM events
  WHERE type = 'action.state' AND payload ->> '$.state' = 'approved'
  GROUP BY 1
), sent AS (
  SELECT a.id, approved.n FROM actions a JOIN approved ON a.id = approved.action
  WHERE a.authorised_by GLOB 'approval:*' AND a.tool = 'draft_message' AND a.operation = 'send'
)
UPDATE drafts SET context = json_set(context, '$.acted', coalesce(
  (SELECT n FROM sent WHERE sent.id = drafts.action_id), 0))
WHERE state IN ('sent', 'sending') AND text_blob NOT GLOB 'purged:*'
  AND (context ->> '$.acted' IS NOT NULL OR action_id IN (SELECT id FROM sent));
