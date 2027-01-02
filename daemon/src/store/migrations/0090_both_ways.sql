-- A tracker may write into the sheet that it follows, once the owner has said so (L94, rule 12).
-- in: only from the sheet into the tracker. both: what was changed in the tracker alone goes into its cell, too.
ALTER TABLE sheet_links ADD COLUMN goes TEXT NOT NULL DEFAULT 'in' CHECK (goes IN ('in', 'both'));
-- What was tried last: the digest of the version and of all that was to go into it, when, how many cells, and the edit or
-- why there is none. The same is never tried twice.
ALTER TABLE sheet_links ADD COLUMN wrote TEXT CHECK (wrote IS NULL OR json_valid(wrote));
