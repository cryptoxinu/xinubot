-- When it was last asked in vain whether what fired it still holds, and how often in a row since the host woke up or came
-- back to the network. What lies between two tries counts only then, so a sleep is no day in which nobody could say it.
ALTER TABLE occurrences ADD COLUMN unknown_at INTEGER;
ALTER TABLE occurrences ADD COLUMN unknown_tries INTEGER;
