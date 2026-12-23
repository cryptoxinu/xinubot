-- A provider can have several sign-ins, each with its own credit. Null: the row speaks of the whole provider.
ALTER TABLE credits ADD COLUMN profile TEXT;
