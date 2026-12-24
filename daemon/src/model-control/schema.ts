/**
 * The schema for this lane's own overrides: the thread-, automation- and message-level model choices, the per-bot
 * choices, and the one cross-bot "everyone" default (L40). The bot-, space- and everyone-level *config* lives in the
 * `home/` repo (L11); this table holds only what the owner changes at runtime through the Models surface.
 *
 * The store's migration authorizer forbids a module from creating its own table through `prepare` (schema changes are
 * the store's alone), so the table is made by a migration, not by the store at construction. Migration 0006 (L04)
 * already added the `profile` column this lane needs on `usage`/`credits`; this migration adds only what is missing.
 *
 * It is carried as a bundled `Migration` rather than a shipped `.sql` file until the sibling migrations 0009–0011 land
 * through the build/next merge: `shippedMigrations()` forbids a gap in the numbered files, so the `.sql` file is added
 * with the next free number (0012) at that merge, with this exact SQL. Hermetic tests append `modelChoicesMigration` to
 * `shippedMigrations()` so a fresh store and an upgraded one agree on the shape (L40-CR-2).
 */
import type { Migration } from '../store/migrate.ts';

/** The one revision row id; a single counter bumped on every applied change (L40-A7). */
export const MODEL_CHOICES_REVISION_ID = 1;

/** The DDL for the `model_choices` override table and its revision counter. Kept byte-for-byte with the 0012 file. */
export const MODEL_CHOICES_SQL = `
CREATE TABLE model_choices (
  -- message | thread | automation | bot | space | everyone (SCOPE_ORDER).
  scope_kind TEXT NOT NULL,
  -- The scope's id; the empty string for the keyless 'everyone' scope.
  scope_id   TEXT NOT NULL DEFAULT '',
  -- talk | write_out | background | vision (Role).
  role       TEXT NOT NULL,
  -- The chosen Selection as JSON: { refs, mode, headroomPct? }.
  choice     TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (scope_kind, scope_id, role)
) STRICT;

-- One counter, so a change-for-everyone can be previewed against a revision and applied only if the store has not moved
-- on (L40-A7). It starts at 0, the revision a first preview binds to.
CREATE TABLE model_choices_meta (
  id       INTEGER PRIMARY KEY CHECK (id = ${MODEL_CHOICES_REVISION_ID}),
  revision INTEGER NOT NULL
) STRICT;
INSERT INTO model_choices_meta (id, revision) VALUES (${MODEL_CHOICES_REVISION_ID}, 0);
`;

/**
 * This lane's migration, at the given version. Production ships it as `0012_model_choices.sql`; tests append it to
 * `shippedMigrations()` with the next free version (9 in a tree that has 0001–0008), so `migrate()` applies the same
 * SQL and fresh and upgraded stores agree.
 */
export function modelChoicesMigration(version: number): Migration {
  return { version, name: `${String(version).padStart(4, '0')}_model_choices.sql`, sql: MODEL_CHOICES_SQL };
}
