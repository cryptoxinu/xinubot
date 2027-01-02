-- A leave under which runs the owner did not start may draw on a subscription plan (R-637, L39b). Names: 07-contracts.md
-- section 13.27. Without a leave nothing changes: child runs, hand-overs and automations stay off the plan. The only
-- place that decides is `runtime/plan-leaves.ts`; these tables hold what it reads and writes.

-- One signed leave. `work` is 'all' (all of the owner's own work) or a `<bot>/<slug>` of one automation. A re-signature
-- with more turns or other work is a new row; its id is the revision a reservation binds to. `turns_a_day` 0 is a leave
-- the device narrowed to nothing. A leave that hangs on a mandate (`mandate_id`) ends when the mandate does. `ended_by`:
-- the owner took it back, the vendor said no, or its sign-in was removed or became another account.
CREATE TABLE plan_leaves (
  id TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL,
  work TEXT NOT NULL,
  turns_a_day INTEGER NOT NULL CHECK (turns_a_day >= 0),
  mandate_id TEXT,
  signed_at INTEGER NOT NULL,
  ended_at INTEGER,
  ended_by TEXT CHECK (ended_by IN ('owner', 'vendor', 'sign_in')),
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX plan_leaves_live ON plan_leaves (account_id, work) WHERE ended_at IS NULL;
CREATE INDEX plan_leaves_by_mandate ON plan_leaves (mandate_id) WHERE mandate_id IS NOT NULL;

-- One turn held, used or given back against a leave. Written before the request, in the transaction that counts them.
-- `work` and `account_id` are the scope the turn counted under, so the day's count survives a leave being replaced:
-- it is keyed by account, work and day, never by one leave row. `day` is the owner's day (`periods`) at the reservation,
-- and the turn counts in that day whatever the clock does later. `marked_at` is the durable mark set right before the
-- prompt is sent: NULL means the request surely never left (a restart gives the turn back), set means it may have gone
-- out (a restart counts it as used). One reservation has one identity: (run_id, step_id, attempt); a second admission
-- check for the same turn finds this row and takes no second turn.
CREATE TABLE plan_turns (
  id TEXT PRIMARY KEY NOT NULL,
  leave_id TEXT NOT NULL REFERENCES plan_leaves,
  account_id TEXT NOT NULL,
  work TEXT NOT NULL,
  day TEXT NOT NULL,
  run_id TEXT NOT NULL,
  root_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  automation TEXT,
  state TEXT NOT NULL CHECK (state IN ('held', 'used', 'released')),
  marked_at INTEGER,
  created_at INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX plan_turns_identity ON plan_turns (run_id, step_id, attempt);
-- Counting the day's held-or-used turns for a scope, and finding what is in flight on a sign-in (held and marked).
CREATE INDEX plan_turns_count ON plan_turns (account_id, work, day, state);
CREATE INDEX plan_turns_inflight ON plan_turns (account_id, state, marked_at);
CREATE INDEX plan_turns_by_leave ON plan_turns (leave_id);
