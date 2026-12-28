import type { JsonObject } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { kindOf } from '../home-paths.ts';
import type { Tx } from '../../store/index.ts';

/*
 * What came of the import of an earlier assistant (L15): the things that it asked for, and what the owner's yes has made of
 * them. An import that was a mistake is taken back whole, so all of it goes with the import.
 */

const REFS = '(SELECT value FROM json_each(?1))';
const THESE = `(SELECT id FROM imports WHERE kind = 'folder' AND id IN ${REFS})`;
/** In SQL, of a proposal `p`: the import that has asked for it. */
export const BROUGHT_BY = "coalesce(p.source ->> '$.importId', p.source ->> '$.sourceId')";
/** In SQL: the proposals of the imports that are given as `?1`. */
export const ASKED_BY = `SELECT p.id FROM proposals p WHERE ${BROUGHT_BY} IN ${THESE}`;

/**
 * What goes with an import: the later ones that have kept its conversations, its proposals, and the facts that came of
 * these. Not the other way: whoever takes away the conversations alone keeps what stood in the notes.
 */
export const GOES_WITH_IMPORT = `
  SELECT i.report ->> '$.chatsBy' AS ref FROM imports i WHERE i.id IN ${THESE} AND i.report ->> '$.chatsBy' IS NOT NULL
  UNION SELECT w.value FROM imports i, json_each(i.report, '$.chatsWere') w WHERE i.id IN ${THESE}
  UNION ${ASKED_BY}
  UNION SELECT f.id FROM facts f WHERE f.source_msg IN (${ASKED_BY})`;

/** A task or a routine is one thing. What an import has made goes whole, whoever has changed or switched it since. */
export const goesWhole = (path: string): boolean => ['skill', 'automation'].includes(kindOf(path) ?? '');

const namesImport = (r: Reader, tombstoneId: string): boolean =>
  r
    .prepare(
      `SELECT 1 FROM tombstones t, json_each(t.match, '$.refs') x JOIN imports i ON i.id = x.value
       WHERE t.id = ? AND i.kind = 'folder' LIMIT 1`,
    )
    .get([tombstoneId]) !== undefined;

/**
 * The owner had let a line of the import take the place of something known. With the import that holds again, as a new row:
 * one that was replaced stays as it was. `gone`: the rows that were deleted just now and held until then.
 */
export function bringBackReplaced(
  t: Tx,
  gone: readonly string[],
  { tombstoneId, newId, now }: { tombstoneId: string; newId: () => string; now: number },
): void {
  if (gone.length === 0 || !namesImport(t, tombstoneId)) return;
  const before = t
    .prepare(
      `SELECT * FROM facts f WHERE superseded_by IN ${REFS} AND value <> '(none)'
         AND id NOT IN (SELECT x.value FROM tombstones t, json_each(t.match, '$.refs') x)
         AND NOT EXISTS (SELECT 1 FROM facts o WHERE o.valid_to IS NULL AND o.subject = f.subject COLLATE NOCASE
           AND o.predicate = f.predicate COLLATE NOCASE AND (o.scope = f.scope OR o.scope = 'owner' OR f.scope = 'owner'
             OR o.space IS f.space))
       ORDER BY n DESC`,
    )
    .all([JSON.stringify(gone)]);
  const seen = new Set<string>();
  for (const row of before) {
    const key = JSON.stringify([row['scope'], row['subject'], row['predicate']]).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const { n, ...said } = row;
    void n;
    const fact = { ...said, id: newId(), valid_to: null, superseded_by: null, created_at: now };
    const columns = Object.keys(fact);
    t.prepare(`INSERT INTO facts (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`).run(
      Object.values(fact),
    );
  }
}

/** Who somebody is to the owner, as an import had it and the owner took it, unless they have said something else since. */
export function forgetAudiences(t: Tx, imports: readonly string[]): void {
  t.prepare(
    `UPDATE entities SET audience = NULL, audience_confirmed = 0 WHERE EXISTS (
       SELECT 1 FROM proposals p WHERE p.id IN (${ASKED_BY}) AND p.kind = 'audience' AND p.state = 'accepted'
         AND p.change ->> '$.entity' = entities.id AND p.change ->> '$.audience' = entities.audience)`,
  ).run([JSON.stringify(imports)]);
}

/**
 * The imports that the owner can still take back in a space, the newest first. One that only kept the conversations of
 * another goes with that one, and of one that was taken back nothing is left that names it.
 */
export const takenIn = (r: Reader, space: string): JsonObject[] =>
  r
    .prepare(
      `SELECT i.id, i.created_at AS at FROM imports i
       WHERE i.kind = 'folder' AND i.state <> 'reading' AND i.report ->> '$.space' = ?1 AND i.report ->> '$.dryRun' = 0
         AND NOT EXISTS (SELECT 1 FROM imports l WHERE l.report ->> '$.chatsBy' = i.id
           OR i.id IN (SELECT w.value FROM json_each(l.report, '$.chatsWere') w))
         AND EXISTS (SELECT 1 FROM import_items x WHERE x.import_id IN (i.id, i.report ->> '$.chatsBy'))
       ORDER BY i.created_at DESC, i.id DESC LIMIT 20`,
    )
    .all([space])
    .map((x) => ({ id: String(x['id']), at: Number(x['at']) }));
