-- Where a run comes from (R-491): the owner, a job of theirs that somebody else's mail or call fired, or anything else. It
-- is what a kept login under "Always" goes by. Only `engine/origin.ts` writes it, once, while the run waits to begin; a run
-- that names no cause is `other`. Of the rows from before, those that a message of the owner began are theirs.
ALTER TABLE runs ADD COLUMN origin TEXT NOT NULL DEFAULT 'other' CHECK (origin IN ('owner', 'job_fired', 'other'));
UPDATE runs SET origin = 'owner' WHERE source = 'owner' AND parent_id IS NULL;

CREATE TRIGGER runs_origin_stays BEFORE UPDATE OF origin ON runs
WHEN OLD.state <> 'queued' OR OLD.origin <> 'other'
BEGIN SELECT RAISE (ABORT, 'where a run comes from is fixed'); END;
CREATE TRIGGER runs_origin_of_parent BEFORE UPDATE OF origin ON runs
WHEN NEW.parent_id IS NOT NULL AND NEW.origin <> 'other'
  AND NEW.origin IS NOT (SELECT p.origin FROM runs p WHERE p.id = NEW.parent_id)
BEGIN SELECT RAISE (ABORT, 'a run below another one comes from where that one does'); END;
