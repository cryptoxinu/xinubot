-- Who let a device in, so that whatever came in through a stranger's device goes with it (R-333).
-- Names: docs/plan/07-contracts.md, section 2.
-- The device that signed the offer. Null: paired at Xinu Host.
ALTER TABLE devices ADD COLUMN let_in_by TEXT;
-- 32 random bytes that the device gave after its pairing. With them a restored daemon proves that it is the same one.
ALTER TABLE devices ADD COLUMN continuity TEXT;
