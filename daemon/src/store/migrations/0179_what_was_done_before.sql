-- What had been answered, refused and done in a work when a message of the owner came to it (`done`), and the works that have
-- read the message before (`earlier`). It holds ids alone. What is not among them came after the message, on any clock.
ALTER TABLE messages ADD COLUMN work_note TEXT CHECK (work_note IS NULL OR json_valid(work_note));
