-- Systems that a bot builds (L41a): code with tests, whose steps the clock starts. The code in force lies in `home/`. Here
-- is what is in force and by what right, each draft and version, what each run gave, and the book on paper.
CREATE TABLE systems (
  bot TEXT NOT NULL,
  slug TEXT NOT NULL CHECK (length(slug) BETWEEN 1 AND 39),
  space TEXT NOT NULL,
  version INTEGER NOT NULL,
  digest TEXT NOT NULL,
  previous_digest TEXT,
  state TEXT NOT NULL CHECK (state IN ('on', 'paused', 'held', 'stopped', 'removed')),
  -- Of one that is held: why, as a word of ours.
  reason TEXT,
  -- Free, or signed with the addresses that stood on the sheet.
  authority TEXT NOT NULL CHECK (json_valid(authority)),
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  thread_id TEXT,
  since INTEGER NOT NULL,
  removed_at INTEGER,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (bot, slug)
) STRICT;
-- A draft that has passed its checks, and what became a version of it. A tap on "Keep" and a way back take it from here.
CREATE TABLE system_versions (
  bot TEXT NOT NULL,
  slug TEXT NOT NULL,
  space TEXT NOT NULL,
  digest TEXT NOT NULL,
  -- Null: nobody has kept it.
  version INTEGER,
  manifest TEXT NOT NULL CHECK (json_valid(manifest)),
  files TEXT NOT NULL CHECK (json_valid(files)),
  -- The addresses that its chat was given unchanged, each with who gave it.
  given TEXT NOT NULL CHECK (json_valid(given)),
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  thread_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (bot, slug, digest)
) STRICT;
CREATE INDEX system_versions_by_thread ON system_versions (thread_id);
CREATE INDEX system_versions_by_run ON system_versions (run_id);
-- One run of a step. It is written with the end of its occurrence, so it is there once or not at all.
CREATE TABLE system_runs (
  occurrence_id TEXT PRIMARY KEY NOT NULL,
  bot TEXT NOT NULL,
  slug TEXT NOT NULL,
  space TEXT NOT NULL,
  step TEXT NOT NULL,
  digest TEXT NOT NULL,
  -- What went in and what came out: the same input gives the same result.
  input_sha TEXT,
  result_sha TEXT,
  result TEXT NOT NULL CHECK (result IN ('nothing', 'report', 'failed')),
  reason TEXT,
  as_of TEXT,
  because TEXT CHECK (because IS NULL OR json_valid(because)),
  rows TEXT CHECK (rows IS NULL OR json_valid(rows)),
  log TEXT,
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  due_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX system_runs_by_step ON system_runs (bot, slug, step, created_at);
-- The book on paper. Money, prices and quantities are millionths, in whole numbers.
CREATE TABLE system_orders (
  bot TEXT NOT NULL,
  slug TEXT NOT NULL,
  intent TEXT NOT NULL,
  digest TEXT NOT NULL,
  occurrence_id TEXT NOT NULL,
  instrument TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('buy', 'sell')),
  quantity INTEGER NOT NULL,
  limit_micro INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('open', 'filled', 'refused')),
  refusal TEXT,
  fill_micro INTEGER,
  cost_micro INTEGER,
  filled_at INTEGER,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (bot, slug, intent)
) STRICT;
CREATE TABLE system_marks (
  bot TEXT NOT NULL,
  slug TEXT NOT NULL,
  instrument TEXT NOT NULL,
  -- A price, or a split or a dividend.
  kind TEXT NOT NULL CHECK (kind IN ('mark', 'split', 'dividend')),
  at INTEGER NOT NULL,
  micro INTEGER NOT NULL,
  digest TEXT NOT NULL,
  occurrence_id TEXT NOT NULL,
  -- The day of the owner on which it was kept.
  day TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (bot, slug, instrument, kind, at)
) STRICT;
