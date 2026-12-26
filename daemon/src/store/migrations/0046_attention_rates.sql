-- What the owner has said about results that nobody asked for: "less like this", or never (R-440). `class` is a digest of the
-- work that they come from, so that no name of it stands here.
CREATE TABLE attention_rates (
  space TEXT NOT NULL,
  kind TEXT NOT NULL,
  class TEXT NOT NULL,
  word TEXT NOT NULL CHECK (word IN ('less', 'never')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (space, kind, class)
) STRICT;
