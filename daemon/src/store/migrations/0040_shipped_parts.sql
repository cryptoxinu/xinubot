-- Which starter a bot came from and each text as it shipped (R-567), so that a new version of the starter can be joined
-- with what the owner and the bot have changed since. All of it is ours: `part` is the path below the folder of the bot.
CREATE TABLE shipped_parts (
  bot TEXT NOT NULL,
  part TEXT NOT NULL,
  recipe TEXT NOT NULL,
  version TEXT NOT NULL,
  given TEXT NOT NULL,
  change_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (bot, part)
) STRICT;
