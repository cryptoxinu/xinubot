-- The number that the disk gives to a folder of the owner. It stays the same when the folder gets another name or another
-- place on that disk, so what the owner said of the folder goes with it. Null: nobody has looked since this column came.
ALTER TABLE folders ADD COLUMN file_no TEXT;
