-- For which work a firing began, as `workOf` in `scheduler/tag.ts` writes it: that routine and what it was to do. So what
-- its run asks the owner ends with that work (R-707). Null for a firing from before this, whose questions stay as they are.
ALTER TABLE occurrences ADD COLUMN begun_as TEXT;
