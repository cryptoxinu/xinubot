-- What somebody tried who is not the owner, one row for each sender, way and kind of try, and whom the owner has blocked.
CREATE TABLE tries (
  id INTEGER PRIMARY KEY,
  -- mail, slack, telegram, text, file, pairing, call: by which way it came.
  way TEXT NOT NULL,
  kind TEXT NOT NULL,
  -- The space of the account by which it came. Null: it came to the daemon itself.
  space TEXT,
  account_id TEXT,
  -- The address, number or id that the service gives. It proves nobody.
  who TEXT NOT NULL,
  -- What was asked, and what was done about it, in words of code.
  asked TEXT NOT NULL,
  done TEXT NOT NULL,
  times INTEGER NOT NULL DEFAULT 1 CHECK (times > 0),
  first_at INTEGER NOT NULL,
  last_at INTEGER NOT NULL,
  -- The message or file that was counted last, so that reading it again is no other try.
  last_ref TEXT NOT NULL,
  -- The one line that the owner got. Null: none was due.
  card_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX tries_one ON tries (way, kind, who, ifnull(space, ''));
CREATE INDEX tries_newest ON tries (last_at);

CREATE TABLE blocked_senders (
  way TEXT NOT NULL,
  who TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (way, who)
) WITHOUT ROWID;
