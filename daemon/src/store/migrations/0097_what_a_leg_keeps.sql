-- L87, rule 4. The money that a leg keeps from its first moment on. It says up to which total of its run, with everything
-- below that, so what the leg spends comes out of it by itself. Null: it keeps nothing, as the first leg of every run.
ALTER TABLE run_legs ADD COLUMN reserved_to_micro INTEGER CHECK (reserved_to_micro >= 0);
-- Read for each request that costs money, beside a row for every message that the owner ever wrote.
CREATE INDEX run_legs_reserved ON run_legs (run_id) WHERE ended_at IS NULL AND reserved_to_micro IS NOT NULL;
