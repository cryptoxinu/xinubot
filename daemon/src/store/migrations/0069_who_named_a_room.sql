-- Who gave a room its name (L92d): `owner`, or the id of the account or of the link that brought it. Null: it is older than
-- this column, and nobody knows. Only what the owner has named is their own word; every other name is text from outside.
ALTER TABLE house_rooms ADD COLUMN name_by TEXT;
