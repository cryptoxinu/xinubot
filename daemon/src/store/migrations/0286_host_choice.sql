-- Tie a signed folder to the particular choice in Xinu Host, including across a restart.
ALTER TABLE folders ADD COLUMN host_choice TEXT;
