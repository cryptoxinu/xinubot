-- The wiki reads more than mail (L38c): each kind of source, who wrote it, and since when a page may carry something of it.
ALTER TABLE wiki_sources RENAME TO wiki_sources_before;
CREATE TABLE wiki_sources (
  id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'wks_*' AND length(id) = 30),
  space TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('mail', 'added', 'said', 'slack', 'telegram', 'text', 'event', 'found')),
  account_id TEXT,
  binding TEXT,
  item_digest TEXT NOT NULL,
  ref TEXT CHECK (json_valid(ref)),
  title TEXT,
  blob TEXT,
  text TEXT,
  at INTEGER NOT NULL,
  by_owner INTEGER NOT NULL CHECK (by_owner IN (0, 1)),
  -- An id of `entities`, or the name of a bot for what it found. Null: the owner, or nobody whose name is known.
  by TEXT,
  text_digest TEXT,
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  state TEXT NOT NULL CHECK (state IN ('present', 'gone', 'refused', 'blocked', 'fetching')),
  blocked_by TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (space, item_digest),
  CHECK (blob IS NULL OR kind = 'added'),
  CHECK (text IS NULL OR kind IN ('said', 'found'))
) STRICT;
INSERT INTO wiki_sources (id, space, kind, account_id, binding, item_digest, ref, title, blob, text, at, by_owner, by,
    text_digest, labels, state, blocked_by, created_at)
  SELECT id, space, kind, account_id, binding, item_digest, ref, title, blob, text, at, by_owner, NULL,
    text_digest, labels, state, blocked_by, created_at FROM wiki_sources_before;
DROP TABLE wiki_sources_before;

-- The `rev` of the page at the first writing that had this source before it. A line of an older one holds nothing of it.
ALTER TABLE wiki_links ADD COLUMN done_rev INTEGER;
-- The `rev` at which the source was forgotten. What was written from `done_rev` up to it is hidden until the undo.
ALTER TABLE wiki_links ADD COLUMN blocked_rev INTEGER;
CREATE INDEX wiki_links_waiting ON wiki_links (state, queued_at);
CREATE INDEX wiki_lines_of_page ON wiki_lines (page_id, section, n);

-- What an account held before it came to this space is nothing for the wiki of this space. Whoever moves it, says so here.
CREATE TRIGGER wiki_account_moved AFTER UPDATE OF space ON accounts WHEN OLD.space <> NEW.space
BEGIN
  INSERT INTO cursors (account_id, stream, position, created_at) VALUES (NEW.id, 'wiki', '{"moved":true}', NEW.created_at)
    ON CONFLICT (account_id, stream) DO UPDATE SET position = excluded.position;
END;
