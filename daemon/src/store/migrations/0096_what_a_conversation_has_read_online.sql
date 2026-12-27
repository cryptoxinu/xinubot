-- For L45c (CHANGES 1305): which files at a service a conversation has read, and as what. An edit goes only into one that
-- it has. The labels of a conversation say that it has read something private, and not what.
--
-- `source` is how labels name the file, `tag` the digest of what was read. No name and no word of a file stands here.
-- Conversations from before this have no row, so they read a file once more before they change it.
CREATE TABLE online_reads (
  thread_id TEXT NOT NULL,
  source TEXT NOT NULL,
  tag TEXT NOT NULL,
  account_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (thread_id, source, tag)
) STRICT;
