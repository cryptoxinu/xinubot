-- The owner can switch on that work in the background uses a plan (R-718). Two things were missing for that.

-- Which device signed the leave, so that one signed by a device that was never the owner's ends with that device. NULL:
-- signed before this was kept.
ALTER TABLE plan_leaves ADD COLUMN signed_by TEXT;

-- A run whose share of the day is used up, and that no other model may take over, waits for the next day in place of
-- ending. `opens_at` is when that day begins. NULL: the run waits for the owner to be done with the sign-in, as before.
ALTER TABLE plan_waits ADD COLUMN opens_at INTEGER;
