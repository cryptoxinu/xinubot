-- Work in the bot's own Mac (L60c). A project is a folder in the account for work there, with the hosts that the owner's
-- word was for. A job is one program that runs in it; its row outlives the daemon, so a long one is found again.
CREATE TABLE desk_projects (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'dpr_*' AND length(id) = 30),
  thread_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  bot TEXT NOT NULL,
  space TEXT NOT NULL,
  name TEXT NOT NULL,
  -- Null: it began empty.
  repository TEXT,
  hosts TEXT NOT NULL CHECK (json_valid(hosts)),
  -- Of all that was laid into it.
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX desk_projects_by_thread ON desk_projects (thread_id);
CREATE INDEX desk_projects_by_run ON desk_projects (run_id);
CREATE TABLE desk_jobs (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'djb_*' AND length(id) = 30),
  project_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  bot TEXT NOT NULL,
  space TEXT NOT NULL,
  -- `part`: a script of a skill or a plug-in. `agent`: a coding agent. `sign_in`: the vendor's program signs in there.
  kind TEXT NOT NULL CHECK (kind IN ('command', 'part', 'agent', 'sign_in')),
  command TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('starting', 'running', 'over', 'lost')),
  -- The start of the guest in which it runs. It lives in no other one.
  attempt INTEGER NOT NULL,
  -- The id and the digest of the credential of its way out, so that the next daemon lets the same job go on. Never the
  -- credential itself. Null: it has no network.
  way TEXT CHECK (way IS NULL OR json_valid(way)),
  ended_by TEXT,
  exit_code INTEGER,
  left_over TEXT NOT NULL CHECK (json_valid(left_over)),
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  -- The bot has heard of its end, or somebody waited for it.
  is_told INTEGER NOT NULL CHECK (is_told IN (0, 1)),
  until_at INTEGER NOT NULL,
  ended_at INTEGER,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX desk_jobs_by_thread ON desk_jobs (thread_id);
CREATE INDEX desk_jobs_by_run ON desk_jobs (run_id);
CREATE INDEX desk_jobs_open ON desk_jobs (state) WHERE ended_at IS NULL;
