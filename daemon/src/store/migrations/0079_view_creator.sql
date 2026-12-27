-- R-591. A kept view can outlive its card and every revision that its maker wrote.
ALTER TABLE views ADD COLUMN created_by TEXT NOT NULL DEFAULT 'engine' CHECK (created_by IN ('bot', 'engine'));

-- Before second opinions, even views written by tools (by = 'code') belonged to bot cards.
-- For a missing card, take the creator saved in a revision if there is one. Without that marker, a first
-- revision by the bot says that the card was the bot's. A redraw raises the row's number but not the one in its
-- body. A later revision by the bot proves nothing: a comparison without its card could once be changed.
-- The first comparisons predate the marker too. Their blocks survive a rename, a simpler presentation and pruning.
UPDATE views SET created_by = coalesce(
  (SELECT c.created_by FROM cards c WHERE c.id = views.card_id),
  (SELECT r.body ->> '$.createdBy' FROM view_revs r
   WHERE r.view_id = views.id AND r.body ->> '$.createdBy' IN ('bot', 'engine')
   ORDER BY r.rev DESC LIMIT 1),
  (SELECT 'bot' FROM view_revs r
   WHERE r.view_id = views.id AND r.by = 'bot' AND r.body ->> '$.rev' = 1),
  CASE WHEN body ->> '$.lead' = 'both' AND body ->> '$.blocks[0].id' = 'both'
         AND body ->> '$.blocks[#-2].id' = 'note' AND body ->> '$.blocks[#-1].id' = 'whole'
       THEN 'engine' ELSE 'bot' END
);

-- If the card has gone but its creation event remains, it too gives the original maker.
-- In particular, an owner edit after card removal could have recorded a guessed creator.
UPDATE views SET created_by = e.payload ->> '$.card.createdBy'
FROM events e
WHERE e.type = 'card.created' AND e.thread_id = views.thread_id
  AND e.payload ->> '$.card.id' = views.card_id AND e.payload ->> '$.card.body.viewId' = views.id
  AND e.payload ->> '$.card.createdBy' IN ('bot', 'engine')
  AND NOT EXISTS (SELECT 1 FROM cards c WHERE c.id = views.card_id);

-- Bringing back a marked revision with an older daemon could also copy the key to the current view.
-- Leave the first revision number of a redraw intact.
UPDATE views SET body = json_remove(body, '$.createdBy') WHERE json_type(body, '$.createdBy') IS NOT NULL;
UPDATE view_revs SET body = json_remove(body, '$.createdBy') WHERE json_type(body, '$.createdBy') IS NOT NULL;
