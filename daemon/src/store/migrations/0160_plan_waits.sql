-- A run the owner did not start waits, rather than falling to its next model, while the owner is working or waiting on
-- the very plan sign-in it would use (R-637 point 5, L39b). It is a real wait, not a question: no card, no push, nothing
-- that says the owner must act; an owner message in the same thread, or the account coming free, goes on at once, and a
-- total deadline from the first wait sends it down its chain. Names: 07-contracts.md section 13.27.

-- One run waiting for a plan sign-in to come free. `created_at` is when it FIRST waited (the row is written once and kept,
-- so its creation time IS its first-wait time): the 15-minute total deadline counts from it and is never renewed across the
-- running interludes between waits, and the oldest waiter on a sign-in goes on first, one at a time. The row is written
-- when the run first waits and removed the moment it reserves, falls to its chain, or ends; a restart drops any whose run
-- is no longer waiting.
CREATE TABLE plan_waits (
  run_id TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
-- Finding the oldest waiter on a sign-in to wake first.
CREATE INDEX plan_waits_by_account ON plan_waits (account_id, created_at);

-- The plan sign-in a run's chosen way resolved to, stamped when the engine starts it on the plan lane (the choice), not
-- derived from the settings later (they change). NULL on a native-lane run. The owner-first wait reads it to tell whether
-- an attended run of the owner's is working on the same sign-in as a run that is about to draw on it unattended.
ALTER TABLE runs ADD COLUMN plan_account TEXT;
