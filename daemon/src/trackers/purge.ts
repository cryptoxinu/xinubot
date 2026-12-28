import type { Json } from '@xinu/proto';
import type { RowPlace } from '../memory/purge/rows.ts';
import type { Row, Tx } from '../store/index.ts';
import { type Revision, isBlank, isGone, revisionOf, revisionsOf } from './rows.ts';
import { settle } from './store.ts';
import { type Values, isEmpty, textOf } from './types.ts';

const REFS = '(SELECT value FROM json_each(?1))';
const KIND = 'record';
/** An address that a person has who goes. An entry of theirs is the address itself, or an object with more about it. */
const ADDRESSES = `SELECT lower(iif(a.type = 'object', ifnull(a.value ->> 'value', a.value ->> 'handle'), a.value))
  FROM entities p, json_each(p.handles) a WHERE p.id IN ${REFS}`;
const OF_PERSON = `c.address IN (${ADDRESSES} AND p.space = c.space)`;

/** For each revision the one that first gave each value it found, and for one that takes something back, each it gave. */
function sources(all: readonly Revision[]): Map<string, { found: Values; gave: Values }> {
  const undone = new Map(all.flatMap((x) => (x.undoneBy === null ? [] : [[x.undoneBy, x.id] as const])));
  const out = new Map<string, { found: Record<string, string>; gave: Record<string, string> }>();
  let now: Record<string, string> = {};
  for (const x of all) {
    const [found, back] = [now, out.get(undone.get(x.id) ?? '')];
    const fields = isBlank(x) ? [] : Object.keys(x.after ?? {});
    const gave = Object.fromEntries(fields.map((f) => [f, back?.found[f] ?? x.id]));
    out.set(x.id, { found, gave });
    now = { ...now, ...gave };
  }
  return out;
}

/**
 * Takes revisions out of the history of a row (rule 29): what they held, and each copy of it, in what stood there before a
 * later change, in what an Undo brought back, and in the row itself. What came from elsewhere stays.
 */
function removeRevisions(t: Tx, ids: string[], tombstoneId: string, rows: readonly Row[]): void {
  const gone = { purged: tombstoneId };
  const out = new Set(ids);
  const put = t.prepare('UPDATE record_history SET before = ?, after = ?, evidence = ? WHERE id = ?');
  const blank = (v: Values | null): string => JSON.stringify(v === null ? null : gone);
  for (const recordId of new Set(rows.map((x) => revisionOf(x).recordId))) {
    const all = revisionsOf(t, recordId);
    const from = sources(all);
    const taken = new Set(
      all.filter((x) => out.has(x.id)).flatMap((x) => x.evidence.map((e) => JSON.stringify(e))),
    );
    const without = (side: Values | null, by: Values): Values | null =>
      side === null || isGone(side)
        ? side
        : Object.fromEntries(Object.entries(side).map(([f, v]) => [f, out.has(textOf(by[f])) ? gone : v]));
    for (const x of all) {
      if (out.has(x.id)) {
        put.run([blank(x.before), blank(x.after), '[]', x.id]);
        continue;
      }
      const { found = {}, gave = {} } = from.get(x.id) ?? {};
      const isBack = Object.values(gave).some((id) => id !== x.id);
      put.run([
        JSON.stringify(without(x.before, found)),
        JSON.stringify(without(x.after, gave)),
        JSON.stringify(isBack ? x.evidence.filter((e) => !taken.has(JSON.stringify(e))) : x.evidence),
        x.id,
      ]);
    }
    const last = all.at(-1);
    const { found = {}, gave = {} } = from.get(last?.id ?? '') ?? {};
    clear(t, recordId, { ...found, ...gave }, out, gone);
  }
}
/** The row without the values that go. One of which nothing is left goes too. */
function clear(t: Tx, id: string, by: Values, out: ReadonlySet<string>, gone: { purged: string }): void {
  const row = t.prepare('SELECT data FROM records WHERE id = ?').get([id]);
  const data = JSON.parse(String(row?.['data'] ?? '{}')) as Json;
  if (typeof data !== 'object' || data === null || Array.isArray(data) || isGone(data)) return;
  const left = Object.fromEntries(Object.entries(data).filter(([f]) => !out.has(textOf(by[f]))));
  if (Object.keys(left).length === Object.keys(data).length) return;
  const isOver = Object.values(left).every(isEmpty);
  t.prepare(
    `UPDATE records SET data = ?1, rev = rev + 1, deleted_at = iif(?2, ifnull(deleted_at, updated_at), deleted_at)
     WHERE id = ?3`,
  ).run([JSON.stringify(isOver ? gone : left), isOver ? 1 : 0, id]);
  if (!isOver) settle(t, id);
}

/**
 * The aims of a tracker go with it, and with the message in which the owner said them. What was told of one has figures
 * of the rows in it, so it also goes with any row of that tracker (R-653).
 */
const OF_AIM = (labels: string): string => `EXISTS (SELECT 1 FROM json_each(${labels}, '$.privateSources') s
    WHERE s.value GLOB 'tracker:*' AND ('col:' || substr(s.value, 9) IN ${REFS}
      OR EXISTS (SELECT 1 FROM aims a WHERE 'aim:' || a.n IN ${REFS}
        AND s.value = 'tracker:' || a.space || '/' || a.collection)
      OR EXISTS (SELECT 1 FROM records k WHERE s.value = 'tracker:' || k.space || '/' || k.collection
        AND (k.id IN ${REFS} OR EXISTS (SELECT 1 FROM record_history h
          WHERE h.record_id = k.id AND 'rch:' || h.id IN ${REFS})))))`;
/** Among the cards. */
export const TELLS_OF_AIM = `(kind = 'notice' AND body ->> 'code' GLOB 'aim_*' AND ${OF_AIM('labels')})`;
/** Among the views `v`. */
export const SHOWS_AIMS = `(v.body ->> '$.ready' = 'aims' AND ${OF_AIM('v.labels')})`;

/** What a purge takes out of the trackers, also while their module is off. */
export const trackerRows: RowPlace[] = [
  {
    ...{ name: 'records.data', table: 'records', kind: KIND, ids: 'rec_', key: 'x.id', at: 'x.created_at' },
    remove: `UPDATE records SET data = :marker, rev = rev + 1, deleted_at = ifnull(deleted_at, :now)
             WHERE id = :key`,
  },
  {
    ...{ name: 'record_history.before record_history.after record_history.evidence' },
    ...{ table: 'record_history', kind: KIND, ids: 'rch:', key: 'x.id', at: 'x.at' },
    // With its row, and with the message, the mail or the page that a value was from.
    goes: `SELECT 'rch:' || h.id AS ref FROM record_history h WHERE h.record_id IN ${REFS}
             OR EXISTS (SELECT 1 FROM json_tree(h.evidence) j WHERE j.key = 'ref' AND j.atom IN ${REFS})`,
    remove: removeRevisions,
  },
  {
    // The names of its fields. What stands in the file of the tracker is read again when the purge is done.
    ...{ name: 'collections.schema collections.views', table: 'collections', kind: KIND, ids: 'col:' },
    ...{ key: "x.space || '/' || x.slug", at: 'x.created_at' },
    title: "'The columns of a tracker'",
    remove: "UPDATE collections SET schema = :marker, views = '[]' WHERE space || '/' || slug = :key",
  },
  {
    ...{ name: 'aims.what aims.before', table: 'aims', kind: KIND, ids: 'aim:', key: 'x.n' },
    ...{ at: 'x.created_at', title: "'An aim'", shows: "''" },
    goes: `SELECT 'aim:' || a.n AS ref FROM aims a WHERE a.said IN ${REFS}
             OR a.before ->> '$.said' IN ${REFS}
             OR 'col:' || a.space || '/' || a.collection IN ${REFS}`,
    remove: 'DELETE FROM aims WHERE n = :key',
  },
  {
    // When somebody was last heard from. It goes with that person, with the mail or the meeting, and with a row or a day
    // that was made of it, as the day would be written there again.
    ...{ name: 'contact_times.address', table: 'contact_times', kind: 'person', ids: 'ctm:', key: 'x.n' },
    ...{ at: 'x.at', title: "'When somebody was last in touch'" },
    goes: `SELECT 'ctm:' || c.n AS ref FROM contact_times c WHERE c.ref IN ${REFS} OR ${OF_PERSON}
             OR EXISTS (SELECT 1 FROM record_history h, json_each(h.evidence) e WHERE e.value ->> 'ref' = c.ref
               AND ('rch:' || h.id IN ${REFS} OR h.record_id IN ${REFS}))`,
    remove: 'DELETE FROM contact_times WHERE n = :key',
  },
  {
    // Open items still know their participants. Once read, only the newest contact links an item to a person.
    ...{
      name: 'extracted_items.content extracted_items.pending_handles',
      table: 'extracted_items',
      kind: KIND,
      ids: 'xit:',
      key: 'x.n',
    },
    ...{ at: 'x.at', title: "'Which mails were read for a tracker'", shows: "''" },
    goes: `SELECT 'xit:' || i.n AS ref FROM extracted_items i JOIN contact_times c ON c.space = i.space AND c.ref = i.ref
           WHERE ${OF_PERSON}
           UNION SELECT 'xit:' || i.n FROM extracted_items i WHERE i.ref IN ${REFS}
             OR (i.state = 'open' AND EXISTS (
               SELECT 1 FROM json_each(i.pending_handles) h
               WHERE h.value IN (${ADDRESSES} AND p.space = i.space)))`,
    remove: 'DELETE FROM extracted_items WHERE n = :key',
  },
];
