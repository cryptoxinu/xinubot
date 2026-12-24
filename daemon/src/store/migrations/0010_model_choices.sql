-- Model control (L40): the thread-, automation- and message-level model-choice overrides this lane owns, the per-bot
-- choices, and the one cross-bot "everyone" default. The bot-, space- and everyone-level *config* lives in the home/
-- repo (L11); this table holds only what the owner changes at runtime through the Models surface. Every column is
-- metadata: a purge of a thread removes its rows. Kept byte-for-byte with MODEL_CHOICES_SQL in model-control/schema.ts.
--
-- Numbered 0009 for this branch (the next free number in a 0001-0008 tree, per ruling 4); the orchestrator renumbers at
-- merge should a sibling lane take 0009 first.
CREATE TABLE model_choices (
  -- message | thread | automation | bot | space | everyone (SCOPE_ORDER).
  scope_kind TEXT NOT NULL,
  -- The scope's id; the empty string for the keyless 'everyone' scope.
  scope_id   TEXT NOT NULL DEFAULT '',
  -- talk | write_out | background | vision (Role).
  role       TEXT NOT NULL,
  -- The chosen Selection as JSON: { refs, mode, headroomPct? }.
  choice     TEXT NOT NULL CHECK (json_valid(choice)),
  -- When the owner first set this override; unchanged by a later edit of the same row.
  created_at INTEGER NOT NULL,
  -- When the owner last changed it; equal to created_at until the first edit.
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (scope_kind, scope_id, role)
) STRICT;

-- One counter, so a change-for-everyone can be previewed against a revision and applied only if the store has not moved
-- on (L40-A7). It starts at 0, the revision a first preview binds to.
CREATE TABLE model_choices_meta (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  revision   INTEGER NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
INSERT INTO model_choices_meta (id, revision, created_at) VALUES (1, 0, unixepoch());
