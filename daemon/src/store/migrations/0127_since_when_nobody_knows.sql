-- Since when nobody can say whether what fired it still holds. It is asked again for a day, and the end of that day has to
-- outlast a restart. NULL: it is known, or nobody has asked yet.
ALTER TABLE occurrences ADD COLUMN unknown_since INTEGER;
