-- The pages of a system (L41b): each as one of its steps wrote it last, for each version by itself, so that the way back
-- to the version before shows the page of that version.
CREATE TABLE system_pages (
  bot TEXT NOT NULL,
  slug TEXT NOT NULL,
  space TEXT NOT NULL,
  digest TEXT NOT NULL,
  page TEXT NOT NULL,
  -- A view of the kit as it was checked. Its pictures are files, named by their digests.
  view TEXT NOT NULL CHECK (json_valid(view)),
  labels TEXT NOT NULL CHECK (json_valid(labels)),
  -- Of when its data are, as its step says it.
  as_of TEXT,
  -- Null: it was written when the draft was tried.
  occurrence_id TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (bot, slug, digest, page)
) STRICT;
