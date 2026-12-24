-- What the run engine (L03) keeps beside the rows of 0002. Names: docs/plan/07-contracts.md, section 2.

-- The last event whose content the run has read, and what waits to be read that is no owner message: ids only.
ALTER TABLE runs ADD COLUMN input_seq INTEGER NOT NULL DEFAULT 0;
ALTER TABLE runs ADD COLUMN inputs TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(inputs));
-- How often a start has found it running, in its present leg.
ALTER TABLE runs ADD COLUMN recoveries INTEGER NOT NULL DEFAULT 0;
-- How many steps the plan allows, and the leg of long work the run is in: empty when the limit ends the run (R-343).
ALTER TABLE runs ADD COLUMN step_limit INTEGER NOT NULL DEFAULT 50 CHECK (step_limit > 0);
ALTER TABLE runs ADD COLUMN leg INTEGER CHECK (leg > 0);
-- The leg in which a step was made: the limits of a run count those of its present one.
ALTER TABLE steps ADD COLUMN leg INTEGER NOT NULL DEFAULT 1 CHECK (leg > 0);
-- Time spent waiting does not count against the deadline.
ALTER TABLE runs ADD COLUMN waiting_since INTEGER;
ALTER TABLE runs ADD COLUMN ended_at INTEGER;
ALTER TABLE runs ADD COLUMN archived_at INTEGER;
ALTER TABLE actions ADD COLUMN state_reason TEXT;
-- Whom a held request asks, so that one a crash leaves over is counted there. With `price_version`: at which price.
ALTER TABLE reservations ADD COLUMN provider TEXT;
ALTER TABLE reservations ADD COLUMN model TEXT;
-- An id of `accounts`: one provider can have several sign-ins.
ALTER TABLE reservations ADD COLUMN profile TEXT;
ALTER TABLE reservations ADD COLUMN request_bytes INTEGER;
ALTER TABLE usage ADD COLUMN profile TEXT;
-- What a request that was refused before any answer would have cost. It is taken as free; null for every other one.
ALTER TABLE usage ADD COLUMN assumed_free_micro INTEGER;

CREATE INDEX runs_active ON runs (state) WHERE state IN ('queued', 'running', 'needs_owner');
CREATE INDEX runs_by_parent ON runs (parent_id) WHERE parent_id IS NOT NULL;
CREATE INDEX runs_to_archive ON runs (ended_at) WHERE ended_at IS NOT NULL AND archived_at IS NULL;
CREATE INDEX actions_open ON actions (expires_at) WHERE state IN ('proposed', 'approved');
CREATE INDEX leases_by_resource ON leases (kind, resource);
CREATE INDEX budget_told ON events (type) WHERE type IN ('budget.warning', 'budget.reached');
