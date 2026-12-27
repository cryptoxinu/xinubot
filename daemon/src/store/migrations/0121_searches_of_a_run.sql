-- How often a run has searched for a file of the owner (L47, rule 1). Each search is counted before its first place is
-- asked, so one that broke off, left no card or ended with the daemon counts as well. Names: 07-contracts.md, section 2.
ALTER TABLE runs ADD COLUMN file_searches INTEGER NOT NULL DEFAULT 0 CHECK (file_searches >= 0);
