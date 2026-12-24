/**
 * What this process has heard from Xinu Host about the rules of the policy (`policy/host-view.ts`). The tables live in
 * memory beside the database and never in its file, so nobody who writes that file, or puts an old one in its place,
 * can answer for Xinu Host: each start asks anew.
 */
export const HOST_TABLES = `
  CREATE TEMP TABLE host_heard (id INTEGER PRIMARY KEY CHECK (id = 1), by TEXT NOT NULL);
  CREATE TEMP TABLE host_rules (
    kind TEXT NOT NULL,
    key TEXT NOT NULL,
    epoch INTEGER NOT NULL,
    revision INTEGER NOT NULL,
    digest TEXT NOT NULL,
    removed INTEGER NOT NULL,
    -- 0: signed in this process just now, and Xinu Host has not heard of it yet.
    told INTEGER NOT NULL,
    PRIMARY KEY (kind, key)
  ) STRICT;
`;
