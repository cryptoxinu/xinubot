-- Whom the owner has written to, by proof. Each proof stands for itself, so that what a bot sent later takes none away
-- (R-163). The binding is that of the account: at a mailbox that was connected anew nobody is known by the old one.
CREATE TABLE contacts_new (
  account_id TEXT NOT NULL,
  binding INTEGER NOT NULL,
  handle TEXT NOT NULL,
  -- In the owner's own Sent folder.
  sent_import_at INTEGER,
  -- A send that the owner approved.
  owner_send_at INTEGER,
  -- The owner's word.
  owner_confirmed_at INTEGER,
  -- A bot sent something there that the owner did not see. It proves nothing.
  bot_send_at INTEGER,
  first_confirmed_at INTEGER NOT NULL,
  last_confirmed_at INTEGER NOT NULL,
  count INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, binding, handle)
) STRICT;
-- Until now a first send always took the owner's approval, so each row is the proof of one. It does not say at which
-- mailbox, so it counts only where the account was never connected anew.
INSERT INTO contacts_new (account_id, binding, handle, owner_send_at, first_confirmed_at, last_confirmed_at, count, created_at)
SELECT c.account_id, a.binding, c.handle, c.first_confirmed_at, c.first_confirmed_at, c.last_confirmed_at, c.count, c.created_at
FROM contacts_sent c JOIN accounts a ON a.id = c.account_id AND a.binding = 1;
DROP TABLE contacts_sent;
ALTER TABLE contacts_new RENAME TO contacts_sent;
