/**
 * The schema for this lane's own overrides: the thread-, automation- and message-level model choices, the per-bot
 * choices, and the one cross-bot "everyone" default (L40). The bot-, space- and everyone-level *config* lives in the
 * `home/` repo (L11); this table holds only what the owner changes at runtime through the Models surface.
 *
 * The store's migration authorizer forbids a module from creating its own table through `prepare` (schema changes are
 * the store's alone), so the table is made by a migration, not by the store at construction. Migration 0006 (L04)
 * already added the `profile` column this lane needs on `usage`/`credits`; this migration adds only what is missing.
 *
 * It ships as `daemon/src/store/migrations/0010_model_choices.sql`, the next contiguous number after L11's
 * `0009_home.sql` (the runner in `migrate.ts` requires `version === index + 1`, so no gap is allowed);
 * `MODEL_CHOICES_SQL` below is kept byte-for-byte with that file as the one source of the shape. The orchestrator
 * renumbers the file at a later merge should a sibling lane take 0010 first (the rename-on-collision convention of
 * CHANGES-271). `modelChoicesMigration` stays for a hermetic test that wants the shape at an arbitrary version.
 */
import type { Migration } from '../store/migrate.ts';

/** The one revision row id; a single counter bumped on every applied change (L40-A7). */
export const MODEL_CHOICES_REVISION_ID = 1;

/** The DDL for the `model_choices` override table and its revision counter. Kept byte-for-byte with the 0009 file. */
export const MODEL_CHOICES_SQL = `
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
  id         INTEGER PRIMARY KEY CHECK (id = ${MODEL_CHOICES_REVISION_ID}),
  revision   INTEGER NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
INSERT INTO model_choices_meta (id, revision, created_at) VALUES (${MODEL_CHOICES_REVISION_ID}, 0, unixepoch());
`;

/**
 * This lane's migration as a bundled `Migration` at an arbitrary version, for a hermetic test that wants the shape
 * without the shipped file. The live store gets the same shape from `0010_model_choices.sql`.
 */
export function modelChoicesMigration(version: number): Migration {
  return { version, name: `${String(version).padStart(4, '0')}_model_choices.sql`, sql: MODEL_CHOICES_SQL };
}
