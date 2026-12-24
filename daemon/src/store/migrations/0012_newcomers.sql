-- Who let a device in, so that whatever came in through a stranger's device goes with it (R-333).
-- Names: docs/plan/07-contracts.md, section 2.
-- The device that signed the offer. Null: paired at Xinu Host.
ALTER TABLE devices ADD COLUMN let_in_by TEXT;
