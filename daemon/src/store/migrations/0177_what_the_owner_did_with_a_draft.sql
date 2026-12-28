-- `context.acted`: the number of the last event when the owner did something with a draft. What they write later has a
-- higher one. For what was done before anybody kept it, everything until now came first.
UPDATE drafts SET context = json_set(context, '$.acted', (SELECT ifnull(max(seq), 0) FROM events))
WHERE context ->> '$.touched' = 1 OR context ->> '$.untouched' = 0 OR state IN ('discarded', 'handed_off');

CREATE INDEX drafts_by_act ON drafts (context ->> '$.acted') WHERE context ->> '$.acted' IS NOT NULL;
