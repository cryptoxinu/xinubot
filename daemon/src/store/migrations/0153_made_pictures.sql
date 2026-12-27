-- X57: each picture that a model was asked to make or to change, with the words that it was asked with. The words are the
-- owner's or a bot's: they go with their conversation and with the card of the picture. `asked`: a request may have left,
-- and nobody knows what came of it. `lost`: it left, no whole answer came, and it may have been paid. `source_blob`: the
-- picture that was changed. `cost_micro`: what was booked for it. `why`: words out of our own lists, and none of an answer.
-- `after_n`: the number of the newest message when it was asked for, and when it ended.
CREATE TABLE made_pictures (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'mpc_*' AND length(id) = 30),
  space TEXT NOT NULL,
  thread_id TEXT NOT NULL REFERENCES threads,
  run_id TEXT NOT NULL,
  root_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  op TEXT NOT NULL CHECK (op IN ('make', 'change')),
  prompt TEXT NOT NULL,
  shape TEXT CHECK (shape IN ('square', 'wide', 'tall')),
  source_blob TEXT,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('asked', 'made', 'refused', 'failed', 'lost')),
  blob TEXT,
  card_id TEXT,
  cost_micro INTEGER,
  why TEXT,
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  after_n INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  ended_at INTEGER
) STRICT;
CREATE INDEX made_pictures_by_thread ON made_pictures (thread_id);
CREATE INDEX made_pictures_by_run ON made_pictures (run_id);
CREATE INDEX made_pictures_by_root ON made_pictures (root_id);
CREATE INDEX made_pictures_by_card ON made_pictures (card_id) WHERE card_id IS NOT NULL;
CREATE INDEX made_pictures_by_file ON made_pictures (blob) WHERE blob IS NOT NULL;
