-- What a row is about, as `<number on the disk>/<when it was made, in ns>`: of a move the thing at its new place, of the
-- Trash the thing that went there. Undo leaves another one that has come to stand there since. Null: a row from before.
ALTER TABLE kept_files ADD COLUMN thing_id TEXT;
