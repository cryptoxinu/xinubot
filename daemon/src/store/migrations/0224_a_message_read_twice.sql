-- A message of the owner that a run had read and that is given to one again: its words came back into it ('words'), or what
-- was held back of it has its name now ('name'). Whoever reads it is told so, and does no step of it a second time.
ALTER TABLE messages ADD COLUMN read_before TEXT CHECK (read_before IS NULL OR read_before IN ('words', 'name'));
