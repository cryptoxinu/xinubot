/**
 * What this process has heard from Xinu Host about the rules of the policy (`policy/host-view.ts`). The tables live in
 * memory beside the database and never in its file, so nobody who writes that file, or puts an old one in its place,
 * can answer for Xinu Host: each start asks anew.
 */
export const HOST_TABLES = `
  CREATE TEMP TABLE host_heard (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    by TEXT NOT NULL,
    -- 1: it has answered in this process, but not the last time. What it said still holds.
    silent INTEGER NOT NULL DEFAULT 0
  );
  CREATE TEMP TABLE host_rules (
    kind TEXT NOT NULL,
    key TEXT NOT NULL,
    epoch INTEGER NOT NULL,
    revision INTEGER NOT NULL,
    digest TEXT NOT NULL,
    removed INTEGER NOT NULL,
    -- 0: signed in this process just now, and Xinu Host has not heard of it yet.
    told INTEGER NOT NULL,
    -- 'rule' or 'bot': taken away without a signature, alone or with its bot.
    closed TEXT,
    -- Of one that was not told: what counted before it (json). Null: nothing did.
    before TEXT,
    PRIMARY KEY (kind, key)
  ) STRICT;
  -- The folders that were closed and the refusals for good that it was told of. taken = 0: it did not keep that one.
  -- value: what a refusal stops (RefusedForGood), or the path of the folder.
  CREATE TEMP TABLE host_closed (
    kind TEXT NOT NULL,
    key TEXT NOT NULL,
    taken INTEGER NOT NULL,
    value TEXT,
    PRIMARY KEY (kind, key)
  ) STRICT;
`;
