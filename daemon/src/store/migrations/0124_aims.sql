-- An aim with a number: "20 books this year" (R-653). Its figure comes from the rows of a tracker each time that somebody
-- looks, so no sum is kept here. `what`: what is counted, to which number and until when, in the form of
-- `trackers/aims/types.ts`. `before`: the same as it was before the newest change, for its Undo.
CREATE TABLE aims (
  n INTEGER PRIMARY KEY,
  space TEXT NOT NULL,
  collection TEXT NOT NULL,
  what TEXT NOT NULL CHECK (json_valid(what)),
  before TEXT CHECK (json_valid(before)),
  -- The first day of the week, the month or the whole time that was looked at last, and what was said of it.
  period TEXT NOT NULL,
  told TEXT CHECK (told IN ('behind', 'reached')),
  -- The notice whose Undo takes the newest change back, and the message with which the owner said it.
  card_id TEXT,
  said TEXT NOT NULL,
  bot TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  -- The owner has dropped it. The row goes 30 days later.
  dropped_at INTEGER
) STRICT;
CREATE INDEX aims_of ON aims (space, collection);
