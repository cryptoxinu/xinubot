-- A talk that goes on from another one up to one of its messages. It points there and copies nothing, so what is forgotten
-- in the old talk or goes into the vault is gone for the new one as well, and nothing is learnt twice. `forked_seq`: the
-- event of that message, which stays when a purge has taken its words.
ALTER TABLE threads ADD COLUMN forked_from TEXT REFERENCES threads;
ALTER TABLE threads ADD COLUMN forked_message TEXT;
ALTER TABLE threads ADD COLUMN forked_seq INTEGER;
CREATE INDEX threads_forked ON threads (forked_from) WHERE forked_from IS NOT NULL;

-- Nothing goes this way from one space, one bot or one device to another, whoever writes the row.
CREATE TRIGGER threads_fork_stays BEFORE INSERT ON threads WHEN NEW.forked_from IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM threads o WHERE o.id = NEW.forked_from AND o.space = NEW.space AND o.bot = NEW.bot
    AND o.private_to IS NEW.private_to)
BEGIN SELECT RAISE (ABORT, 'a talk goes on from one of its own bot, space and device'); END;
CREATE TRIGGER threads_fork_fixed BEFORE UPDATE OF forked_from, forked_message, forked_seq ON threads
BEGIN SELECT RAISE (ABORT, 'what a talk goes on from is fixed'); END;
