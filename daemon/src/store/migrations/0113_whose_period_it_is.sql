-- L87, rule 4. What a leg keeps belongs to one day and one month. It is an amount, and what the requests of that leg have
-- taken since that time comes out of it. A request of an earlier leg or of an earlier day counts where it began and here
-- never: when its bill comes late and small, nothing grows again (0097 counted up to a total of the run).
DROP INDEX run_legs_reserved;
ALTER TABLE run_legs DROP COLUMN reserved_to_micro;
ALTER TABLE run_legs ADD COLUMN reserved_micro INTEGER CHECK (reserved_micro >= 0);
-- When the later one of its day and its month began. Null: this leg has never kept anything.
ALTER TABLE run_legs ADD COLUMN reserved_from INTEGER;
-- Read for each request that costs money. The first leg of a run keeps nothing.
CREATE INDEX run_legs_open ON run_legs (run_id) WHERE ended_at IS NULL AND leg > 1;

-- In which leg of the long work at the top of its tree a request went out. Null: in none, or before this was written down.
ALTER TABLE reservations ADD COLUMN leg INTEGER;
CREATE INDEX usage_of_reservation ON usage (reservation_id);
