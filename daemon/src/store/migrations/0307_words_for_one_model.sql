-- The messages of a run that the owner gave to one model by its name (R-736), as ids. While that one has not answered them
-- no other model reads them. Names: 07-contracts.md, section 2.
ALTER TABLE runs ADD COLUMN named TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(named));
