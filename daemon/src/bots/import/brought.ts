import type { JsonObject } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { note } from '../../memory/ledger.ts';
import type { Tx } from '../../store/index.ts';

/*
 * What came of the import of an earlier assistant (L15): the things that it asked for, and what the owner's yes has made of
 * them. An import that was a mistake is taken back whole, so all of it goes with the import.
 */

const REFS = '(SELECT value FROM json_each(?1))';
const THESE = `(SELECT id FROM imports WHERE kind = 'folder' AND id IN ${REFS})`;
/** In SQL, of a proposal `p`: the import that has asked for it. */
export const BROUGHT_BY = "coalesce(p.source ->> '$.importId', p.source ->> '$.sourceId')";
/**
 * An import that says what an earlier one has asked for already asks for nothing, and is written down as a second one that
 * has said it: under this key, which no text has, with its id and that of the proposal.
 */
const ALSO = 'also:';
const IS_ALSO = `(x.key >= '${ALSO}' AND x.key < 'also;')`;
/**
 * In SQL: the proposals of the imports that are given as `?1`, without those that an import which stays has said as well.
 */
export const ASKED_BY = `SELECT p.id FROM proposals p WHERE ${BROUGHT_BY} IN ${THESE}
  AND ifnull(p.digest, p.id) NOT IN (SELECT ifnull(q.digest, q.id) FROM import_items x JOIN proposals q ON q.id = x.proposal_id
    WHERE ${IS_ALSO} AND x.import_id NOT IN ${REFS})`;
/** In SQL: the facts that came of these, as the import had them. What the owner has said in its place is their word. */
export const FACTS_ASKED_BY = `SELECT f.id FROM facts f JOIN proposals p ON p.id = f.source_msg
  WHERE f.source_msg IN (${ASKED_BY}) AND (f.origin <> 'owner' OR f.value IS p.change ->> '$.value')`;

/**
 * What goes with an import: the later ones that have kept its conversations, its proposals, and the facts that came of
 * these. Not the other way: whoever takes away the conversations alone keeps what stood in the notes.
 */
export const GOES_WITH_IMPORT = `
  SELECT i.report ->> '$.chatsBy' AS ref FROM imports i WHERE i.id IN ${THESE} AND i.report ->> '$.chatsBy' IS NOT NULL
  UNION SELECT w.value FROM imports i, json_each(i.report, '$.chatsWere') w WHERE i.id IN ${THESE}
  UNION ${ASKED_BY}
  UNION ${FACTS_ASKED_BY}`;

/** Of the facts among these those whose value a fact in force that stays has as well. */
export const saidBesides = (r: Reader, refs: readonly string[]): string[] =>
  r
    .prepare(
      `SELECT DISTINCT f.id FROM facts f JOIN facts s ON s.valid_to IS NULL AND s.space IS f.space
         AND s.value = f.value COLLATE NOCASE WHERE f.id IN ${REFS} AND s.id NOT IN ${REFS}`,
    )
    .all([JSON.stringify(refs)])
    .map((x) => String(x['id']));

/** Writes down that this import says these as well, where another one has asked for them. */
export function sayAlso(t: Tx, importId: string, proposals: readonly string[], now: number): void {
  if (proposals.length === 0) return;
  t.prepare(
    `INSERT OR IGNORE INTO import_items (key, import_id, proposal_id, created_at)
       SELECT '${ALSO}' || ?2 || ':' || p.id, ?2, p.id, ?3 FROM proposals p
       WHERE p.id IN ${REFS} AND p.state IN ('open', 'accepted') AND ${BROUGHT_BY} <> ?2`,
  ).run([JSON.stringify(proposals), importId, now]);
}
/** These imports go. What another one has said as well is that one's from here on, the first of them if there are more. */
export function handOver(t: Tx, imports: readonly string[]): void {
  const gone = JSON.stringify(imports);
  t.prepare(`DELETE FROM import_items AS x WHERE ${IS_ALSO} AND import_id IN ${REFS}`).run([gone]);
  const said = t
    .prepare(
      `SELECT p.id, x.key, x.import_id AS heir FROM import_items x JOIN proposals q ON q.id = x.proposal_id
         JOIN proposals p ON p.id = q.id OR p.digest = q.digest
       WHERE ${IS_ALSO} AND ${BROUGHT_BY} IN ${REFS} ORDER BY x.created_at DESC, x.key DESC`,
    )
    .all([gone]);
  const heirs = new Map(said.map((x) => [String(x['id']), x]));
  const give = t.prepare("UPDATE proposals SET source = json_set(source, '$.importId', ?) WHERE id = ?");
  const drop = t.prepare('DELETE FROM import_items WHERE key = ?');
  for (const [id, { key, heir }] of heirs) {
    give.run([String(heir), id]);
    drop.run([String(key)]);
  }
  t.prepare(
    `UPDATE import_items AS x SET import_id = (SELECT ${BROUGHT_BY} FROM proposals p WHERE p.id = x.proposal_id)
     WHERE import_id IN ${REFS} AND proposal_id IN (SELECT value FROM json_each(?2))`,
  ).run([gone, JSON.stringify([...heirs.keys()])]);
}
/** The yes to what an import had asked for, by which somebody is this to the owner. */
export function audienceFrom(r: Reader, entity: string, audience: string): string | null {
  const row = r
    .prepare(
      `SELECT p.id FROM proposals p WHERE p.kind = 'audience' AND p.state = 'accepted' AND ${BROUGHT_BY} IS NOT NULL
         AND p.change ->> '$.entity' = ? AND p.change ->> '$.audience' = ? LIMIT 1`,
    )
    .get([entity, audience]);
  return row === undefined ? null : String(row['id']);
}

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
  // What stood between may have gone with another import before: the log still says what took its place.
  const before = t
    .prepare(
      `WITH RECURSIVE line(id) AS (SELECT value FROM json_each(?1)
         UNION SELECT a.target FROM line JOIN memory_audit a ON a.op = 'replace' AND a.after = line.id
           WHERE a.target IN (SELECT x.value FROM tombstones t, json_each(t.match, '$.refs') x WHERE t.mode = 'purge'
             AND EXISTS (SELECT 1 FROM json_each(t.match, '$.refs') i WHERE i.value GLOB 'imp_*')))
       SELECT * FROM facts f WHERE superseded_by IN (SELECT id FROM line) AND value <> '(none)'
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
    note(t, { op: 'replace', target: String(row['superseded_by']), after: fact.id, origin: 'system' }, now);
  }
}

/** Who somebody is to the owner, as an import had it and the owner took it, unless they have said something else since. */
export function forgetAudiences(t: Tx, imports: readonly string[]): void {
  t.prepare(
    `UPDATE entities SET audience = NULL, audience_confirmed = 0 WHERE EXISTS (
       SELECT 1 FROM proposals p WHERE p.id IN (${ASKED_BY}) AND p.kind = 'audience' AND p.state = 'accepted'
         AND p.source ->> '$.saidSince' IS NULL
         AND p.change ->> '$.entity' = entities.id AND p.change ->> '$.audience' = entities.audience)`,
  ).run([JSON.stringify(imports)]);
}
/**
 * The owner has said themselves who somebody is to them. Where an import says the same, that is their own word from here on
 * and does not go with it. `proposalId`: they said it as a yes to this, which counts unless an import had asked.
 */
export function keepAudience(t: Tx, entity: string, audience: string, proposalId?: string): void {
  const isBrought = `EXISTS (SELECT 1 FROM imports i WHERE i.kind = 'folder' AND i.id = ${BROUGHT_BY})`;
  const asked = t
    .prepare(`SELECT 1 FROM proposals p WHERE p.id = ? AND ${isBrought}`)
    .get([proposalId ?? '']);
  if (asked !== undefined) return;
  t.prepare(
    `UPDATE proposals AS p SET source = json_set(source, '$.saidSince', 1) WHERE p.kind = 'audience'
       AND p.state IN ('open', 'accepted') AND p.change ->> '$.entity' = ? AND p.change ->> '$.audience' = ? AND ${isBrought}`,
  ).run([entity, audience]);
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
         AND EXISTS (SELECT 1 FROM import_items x WHERE x.import_id IN (i.id, i.report ->> '$.chatsBy')
           AND NOT ${IS_ALSO})
       ORDER BY i.created_at DESC, i.id DESC LIMIT 20`,
    )
    .all([space])
    .map((x) => ({ id: String(x['id']), at: Number(x['at']) }));
