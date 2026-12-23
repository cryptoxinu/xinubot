-- Credit paid in advance for one sign-in of a provider. Null: a row from before, or one that speaks of the whole provider.
ALTER TABLE credits ADD COLUMN profile TEXT;
-- The base address that a catalogue price was stated for. A slug that moves to another address leaves it behind.
ALTER TABLE prices ADD COLUMN endpoint TEXT;
-- When a catalogue price was last seen at its source. Null: the owner said it, or a row from before.
ALTER TABLE prices ADD COLUMN checked_at INTEGER;
