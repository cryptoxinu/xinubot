-- For CHANGES 1362: an act of the owner counts for the routine that they saw, and for no other.
--
-- A routine that is made anew under a name that was removed is another one, whatever its numbers say. The id is of the
-- row alone: it is never used again, and it says nothing of the routine.
ALTER TABLE automations ADD COLUMN own_id TEXT NOT NULL DEFAULT '';
UPDATE automations SET own_id = lower(hex(randomblob(16)));
-- Which version somebody wanted when they started it by hand, as `tappedOf` in `scheduler/tag.ts` writes it. Null for
-- what a clock or an event has fired, and for a firing from before this.
ALTER TABLE occurrences ADD COLUMN tapped TEXT;
