-- Every run that took the bot's own Mac (`leases` of the kind `vm`), in the order in which they took it (L60, rule 32).
-- A lease goes with its end, and nothing else says afterwards that a run of a conversation for one device alone was inside
-- meanwhile and may have written over any file in `~/Xinu`. The table is read when somebody looks into that folder next, and
-- the rows that were read then go. It names runs and nothing that was done.
CREATE TABLE mac_holds (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  resource TEXT NOT NULL,
  run_id TEXT,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX mac_holds_by_resource ON mac_holds (resource, seq);

-- Here and not in the code that takes a lease: whoever takes one, by whatever way, stands in the table.
CREATE TRIGGER mac_holds_note AFTER INSERT ON leases WHEN NEW.kind = 'vm'
BEGIN
  INSERT INTO mac_holds (resource, run_id, created_at) VALUES (NEW.resource, NEW.run_id, NEW.created_at);
END;
