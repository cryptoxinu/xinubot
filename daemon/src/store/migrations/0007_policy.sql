-- What the policy engine (L06) keeps beside the rows of 0002. Names: docs/plan/07-contracts.md, section 2.

-- When it left and when it was known to have arrived: the duplicate check and the count of one text read them.
ALTER TABLE actions ADD COLUMN dispatched_at INTEGER;
ALTER TABLE actions ADD COLUMN confirmed_at INTEGER;
-- What the owner was last offered: choices, switches, earlier copies, and the id and end of the grant. No content.
ALTER TABLE actions ADD COLUMN offer TEXT CHECK (json_valid(offer));
ALTER TABLE grants ADD COLUMN state_reason TEXT;

CREATE INDEX actions_by_text ON actions (text_digest) WHERE text_digest IS NOT NULL;
CREATE INDEX cards_by_action ON cards (action_id) WHERE action_id IS NOT NULL;
CREATE INDEX cards_by_kind ON cards (kind, created_at);
CREATE INDEX grants_in_force ON grants (tool, operation, bot, space) WHERE state = 'in_force';
CREATE INDEX grants_by_key ON grants (key_id);
CREATE INDEX approvals_by_action ON approvals (action_id);
CREATE INDEX policy_log_by_time ON policy_log (at);

-- How much a task with untrusted text in it has written to which site by itself, and which addresses it chose there
-- among those it was given. Never the text (R-261).
CREATE TABLE outward_text (
  id INTEGER PRIMARY KEY,
  root_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  origin TEXT NOT NULL,
  how TEXT NOT NULL CHECK (how IN ('named', 'given', 'chosen', 'learned')),
  characters INTEGER NOT NULL CHECK (characters >= 0),
  -- Where a learned address stood: an origin, an id, or `search`.
  learned_from TEXT CHECK ((learned_from IS NOT NULL) = (how = 'learned')),
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX outward_text_by_task ON outward_text (root_id);

-- One signature, one use.
CREATE UNIQUE INDEX approvals_by_nonce ON approvals (key_id, json_extract(body, '$.nonce')) WHERE body IS NOT NULL;
CREATE UNIQUE INDEX grants_by_nonce ON grants (key_id, json_extract(body, '$.nonce')) WHERE json_valid(body);
CREATE TRIGGER approvals_used_once BEFORE UPDATE OF consumed_at ON approvals WHEN OLD.consumed_at IS NOT NULL
BEGIN SELECT RAISE (ABORT, 'the approval was used'); END;

-- A purge is the one change of a row, and the numbers have no gap.
CREATE TRIGGER audit_log_only_purge BEFORE UPDATE OF body, salt ON audit_log
WHEN NEW.salt <> '' OR json_type(NEW.body, '$.purged') IS NOT 'text'
  OR NEW.body <> json_object('purged', json_extract(NEW.body, '$.purged'))
BEGIN SELECT RAISE (ABORT, 'audit_log is append-only'); END;
CREATE TRIGGER audit_log_in_order BEFORE INSERT ON audit_log
WHEN NEW.n <> (SELECT ifnull(max(n), 0) + 1 FROM audit_log)
BEGIN SELECT RAISE (ABORT, 'audit_log has no gaps'); END;
