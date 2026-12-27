import type { MessageBlock } from '@xinu/proto';
import { blobsFrom, letGoOfThreads, rowsFrom } from '../memory/purge/came.ts';
import { type Others, type RowPlace, removeRows, rowPlaces } from '../memory/purge/rows.ts';
import { digests } from '../memory/tombstones.ts';
import type { SqlDriver } from '../store/driver.ts';
import { mirrorMessage } from '../store/fts.ts';
import { type Tx, inCopy } from '../store/index.ts';
import { HEALTH } from '../tools/labels.ts';

/** What stands in a copy, and in a talk that was restored from one, where an answer with such a number was. */
export const NOT_KEPT = 'A health answer was here. Health is not kept in backups.';
const LEFT: MessageBlock[] = [{ type: 'text', text: NOT_KEPT }];
/** In the place of the id of a purge, in what is emptied here. */
const BY = 'health';
const GONE = `purged:${BY}`;
const MARKER = JSON.stringify({ purged: BY });

/** The rows of other parts, in a copy: only the content goes, as no part is there that could settle anything. */
const IN_COPY: Others = {
  action(t, id) {
    t.prepare(
      `UPDATE actions SET target = ?1, facts = ?1, payload_blob = ?2, receipt = iif(receipt IS NULL, NULL, ?1)
       WHERE id = ?3`,
    ).run([MARKER, GONE, id]);
  },
  audit(t, rows) {
    const blank = t.prepare("UPDATE audit_log SET body = ?, salt = '' WHERE n = ?");
    for (const n of rows) blank.run([MARKER, n]);
  },
  mandate(t, what, id) {
    if (what === 'draft') t.prepare('DELETE FROM mandate_drafts WHERE id = ?').run([id]);
  },
  // No run with a number from Apple Health before it writes one of these, and no source brings them.
  ...{ contact: never, grant: never, denial: never, rule: never, vaultItem: never },
};
function never(): never {
  throw new Error('a copy holds something of health where nothing of it can be');
}

/**
 * Takes all that holds a number from Apple Health out of a copy of the database: the days, and what was made with one, at the
 * same places as a purge of them (R-642, point 6). Every copy that leaves the database comes through here before its files
 * are listed: that of a backup and of an export, and the one from before an update. Doing it again changes nothing.
 */
export function withoutHealth(db: SqlDriver): void {
  const has = (name: string): boolean =>
    db.prepare("SELECT 1 AS n FROM sqlite_schema WHERE type = 'table' AND name = ?").get([name]) !==
    undefined;
  if (!has('health_runs')) return;
  const isEmptied = inCopy(db, (t) => {
    // The switch is off in what is restored, and its revision counts on with the epoch.
    db.prepare("DELETE FROM meta WHERE key = 'health_kinds'").run();
    db.prepare('DELETE FROM health_days').run();
    db.prepare("UPDATE client_ops SET body_digest = NULL WHERE route = 'POST /health-days'").run();
    return emptied(db, t);
  });
  // The words of a row that has changed stay in the index until that is made anew.
  if (isEmptied)
    for (const name of ['messages_fts', 'recall_fts'])
      db.exec(`INSERT INTO ${name} (${name}) VALUES ('rebuild')`);
}

function emptied(db: SqlDriver, t: Tx): boolean {
  const places = rowPlaces(IN_COPY);
  const digest = digests(t);
  const found = rowsFrom(t, [HEALTH], { places, digest }).flatMap((x) => x.refs);
  const files = filesOf(db, blobsFrom(t, [HEALTH]));
  letGoOfThreads(t, [HEALTH]);
  if (found.length === 0 && files.length === 0) return false;
  const refs = withAll(t, places, found);
  const about = { tombstoneId: BY, now: 0, digest };
  for (const p of places) if (p.table !== 'events') removeRows(t, p, { ...about, refs });
  sayInTalks(db, refs);
  const events = places.filter((p) => p.table === 'events');
  const [told] = events.map((p) => t.prepare(p.goes ?? '').all([JSON.stringify(refs)]));
  const seqs = [...refs.filter((x) => x.startsWith('evt:')), ...(told ?? []).map((x) => String(x['ref']))];
  sayInEvents(db, refs);
  const rest = seqs.filter((x) => !saysSo(db, x));
  for (const p of events) removeRows(t, p, { ...about, refs: rest });
  const drop = db.prepare('UPDATE blobs SET refs = 0 WHERE sha256 = ?');
  for (const sha of files) drop.run([sha]);
  for (const [table, column] of [
    ['steps', 'result_blob'],
    ['sessions', 'observation_blob'],
  ] as const)
    db.prepare(`UPDATE ${table} SET ${column} = ? WHERE ${column} IN (SELECT value FROM json_each(?))`).run([
      GONE,
      JSON.stringify(files),
    ]);
  return true;
}

/** Of what was asked for and is not built only the name of a tool is kept, so it stays with its talk. */
const STAYS = new Set(['wishes', 'events']);
function withAll(t: Tx, places: readonly RowPlace[], found: readonly string[]): string[] {
  const statements = places.flatMap((p) =>
    p.goes === undefined || STAYS.has(p.table) ? [] : [t.prepare(p.goes)],
  );
  let refs = [...new Set(found)];
  for (let size = 0; size !== refs.length;) {
    size = refs.length;
    const ids = JSON.stringify(refs);
    refs = [...new Set([...refs, ...statements.flatMap((s) => s.all([ids]).map((x) => String(x['ref'])))])];
  }
  return refs;
}

/** The files that hold one: those with the label, and what a model of such a run was given and wrote. */
const filesOf = (db: SqlDriver, labelled: readonly string[]): string[] => [
  ...new Set([
    ...labelled,
    ...db
      .prepare(
        `SELECT result_blob AS sha FROM steps WHERE run_id IN (SELECT run_id FROM health_runs)
           AND result_blob IS NOT NULL
         UNION SELECT observation_blob FROM sessions x WHERE observation_blob IS NOT NULL
           AND EXISTS (SELECT 1 FROM json_each(x.labels, '$.privateSources') WHERE value = ?)`,
      )
      .all([HEALTH])
      .map((x) => String(x['sha'])),
  ]),
];

/** The talk says in that place what was there. */
function sayInTalks(db: SqlDriver, refs: readonly string[]): void {
  const put = db.prepare('UPDATE messages SET blocks = ? WHERE id = ?');
  for (const id of refs.filter((x) => x.startsWith('msg_'))) {
    put.run([JSON.stringify(LEFT), id]);
    mirrorMessage(db, id, LEFT);
  }
  const ids = JSON.stringify(refs);
  db.prepare(
    `UPDATE cards SET fallback = ?1, body = CASE kind WHEN 'notice' THEN ?2 ELSE ?3 END
     WHERE kind IN ('notice', 'text') AND id IN (SELECT value FROM json_each(?4))`,
  ).run([
    NOT_KEPT,
    JSON.stringify({ code: 'health_numbers', text: NOT_KEPT, actions: ['ack'] }),
    JSON.stringify({ markdown: NOT_KEPT }),
    ids,
  ]);
}
/** An app reads a talk by its events, so the one that brought a message brings this line. */
const OF_MESSAGE = "type = 'message.created' AND payload ->> '$.message.id'";
function sayInEvents(db: SqlDriver, refs: readonly string[]): void {
  db.prepare(
    `UPDATE events SET payload = json_set(payload, '$.message.blocks', json(?))
     WHERE ${OF_MESSAGE} IN (SELECT value FROM json_each(?))`,
  ).run([JSON.stringify(LEFT), JSON.stringify(refs.filter((x) => x.startsWith('msg_')))]);
}
const saysSo = (db: SqlDriver, ref: string): boolean =>
  db
    .prepare(`SELECT 1 AS n FROM events WHERE seq = ? AND payload ->> '$.message.blocks[0].text' = ?`)
    .get([Number(ref.slice('evt:'.length)), NOT_KEPT]) !== undefined;
