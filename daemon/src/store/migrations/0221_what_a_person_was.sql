-- L21, rule 19 (CHANGES 1370). The record at hand of several who are one person shows what holds of all of them. What it was
-- by itself stands beside it, as each of the others has its own in its own row, so a split gives back what was there.
-- Its name, its addresses, and how the address books call it. Null: nobody else is joined to it.
ALTER TABLE entities ADD COLUMN own_record TEXT CHECK (json_valid(own_record));
-- The rest of it, who belongs together, and what the owner has said of all of them. It has ids and names of voices alone.
ALTER TABLE entities ADD COLUMN join_state TEXT CHECK (json_valid(join_state));
CREATE INDEX entities_joined ON entities (merged_into) WHERE merged_into IS NOT NULL;
