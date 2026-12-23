-- Credit paid in advance for one sign-in of a provider. Null: a row from before, or one that speaks of the whole provider.
ALTER TABLE credits ADD COLUMN profile TEXT;
-- The base address that a catalogue price was stated for. A slug that moves to another address leaves it behind.
ALTER TABLE prices ADD COLUMN endpoint TEXT;
-- When a catalogue price was last seen at its source. Null: the owner said it, or a row from before. It says nothing about
-- the price, so it is the one column that may be written again.
ALTER TABLE prices ADD COLUMN checked_at INTEGER;
DROP TRIGGER prices_no_update;
CREATE TRIGGER prices_no_update BEFORE UPDATE OF provider, model, version, source, input_micro_per_m, cached_micro_per_m,
  cache_write_micro_per_m, output_micro_per_m, unit_prices, tiers, valid_from, created_at, endpoint ON prices
BEGIN SELECT RAISE (ABORT, 'a price is replaced by a new version'); END;
