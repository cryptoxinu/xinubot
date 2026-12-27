-- L87, rule 4. An open leg has a claim on money, or none, and that is all that is written of it: since when, which is the
-- day and the month for which it holds. How much it keeps is worked out from its own usage each time. An amount that was
-- written down at one time was wrong at another, as after a clock that had to be set back.
ALTER TABLE run_legs DROP COLUMN reserved_micro;
-- Whoever waits for money, or for a computer that the owner has, has let it go. Until now that was read from the run.
UPDATE run_legs SET reserved_from = NULL
WHERE reserved_from IS NOT NULL AND run_id IN (SELECT id FROM runs WHERE state = 'needs_owner'
  AND (needs = 'owner_takeover' OR (needs = 'limit' AND wait_ref IS NOT 'provider')));

-- The requests of a leg that is open now, and of all runs below it, from before 0113 wrote down whose they are.
WITH RECURSIVE below (id, root, leg, since) AS (
  SELECT r.id, r.root_id, l.leg, l.started_at FROM run_legs l JOIN runs r ON r.id = l.run_id WHERE l.ended_at IS NULL
  UNION
  SELECT c.id, c.root_id, b.leg, b.since FROM below b JOIN runs c ON c.parent_id = b.id AND c.root_id = b.root
  WHERE c.leg IS NULL)
UPDATE reservations SET leg = b.leg FROM below b
WHERE reservations.run_id = b.id AND reservations.leg IS NULL AND reservations.created_at >= b.since
  AND reservations.step_id NOT GLOB 'quiet:*';

-- L87, rule 15. The latest word of the owner on a run is its limit, whether it was signed or said. No time says which one
-- is the latest, so both have the number of an event: a message its own, and what was signed the last one before it.
-- 0: the limit is that of the plan. Null: from before this was written down.
ALTER TABLE runs ADD COLUMN limit_seq INTEGER;
ALTER TABLE policy_items ADD COLUMN seq INTEGER;
UPDATE policy_items SET seq = (SELECT ifnull(max(seq), 0) FROM events) WHERE kind = 'limit';
