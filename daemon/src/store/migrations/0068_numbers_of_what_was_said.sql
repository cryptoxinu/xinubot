-- What came first says a number and not a time, as the clock can be put back (CHANGES 1177). `seq` is the number of the
-- last event that there was when the row was written: a message with a higher one came after it.
ALTER TABLE approvals ADD COLUMN seq INTEGER NOT NULL DEFAULT 0;
ALTER TABLE kept_back ADD COLUMN seq INTEGER NOT NULL DEFAULT 0;
ALTER TABLE told_facts ADD COLUMN seq INTEGER NOT NULL DEFAULT 0;
-- The last run and the last session there were when the owner said that a device was never theirs.
ALTER TABLE devices ADD COLUMN out_run INTEGER;
ALTER TABLE devices ADD COLUMN out_session INTEGER;
-- The last change of a file that there was when Undo was pressed.
ALTER TABLE kept_files ADD COLUMN asked_after INTEGER;

-- An answer was written right before the event of its action, and the answers stand in the order in which they came.
UPDATE approvals SET seq = x.seq FROM (
  SELECT a.rowid AS n, max(ifnull(e.seq - 1, 0)) OVER (ORDER BY a.rowid) AS seq
  FROM approvals a LEFT JOIN (
    SELECT payload ->> '$.actionId' AS action, min(seq) AS seq FROM events
    WHERE type = 'action.state' AND payload ->> '$.state' IN ('approved', 'refused') GROUP BY 1
  ) e ON e.action = a.action_id
) x WHERE approvals.rowid = x.n;
-- A word has the time of its message, and a tap one that is as late as all before it. What refuses is rather too late.
UPDATE kept_back SET seq = max(
  ifnull((SELECT max(seq) FROM events WHERE at <= kept_back.created_at), 0),
  ifnull((
    SELECT max(e.seq) FROM messages m
    JOIN events e ON e.thread_id = m.thread_id AND e.type = 'message.created' AND e.payload ->> '$.message.id' = m.id
    WHERE m.role = 'owner' AND m.created_at = kept_back.created_at
  ), 0)
);
-- What was told since the last such word stays told.
UPDATE told_facts SET seq = (SELECT ifnull(max(seq), 0) FROM events)
WHERE created_at > ifnull((SELECT max(created_at) FROM kept_back), 0);
UPDATE devices SET
  out_run = (SELECT ifnull(max(rowid), 0) FROM runs WHERE created_at <= disowned_at),
  out_session = (SELECT ifnull(max(rowid), 0) FROM sessions WHERE started_at <= disowned_at)
WHERE disowned_at IS NOT NULL;
UPDATE kept_files SET asked_after = (SELECT max(k.id) FROM kept_files k WHERE k.created_at <= kept_files.asked_at)
WHERE asked_at IS NOT NULL;
