-- A provider can have several sign-ins, each with its own limits, credit and use. Null: a row from before, or one that
-- speaks of the whole provider.
ALTER TABLE usage ADD COLUMN profile TEXT;
ALTER TABLE credits ADD COLUMN profile TEXT;
-- The base address that a catalogue price was stated for. A slug that moves to another address leaves it behind.
ALTER TABLE prices ADD COLUMN endpoint TEXT;
