import type { Json } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';
import { withValues } from '../trackers/store.ts';
import { type Values, isEmpty } from '../trackers/types.ts';
import { same } from '../trackers/values.ts';
import type { Link } from './link.ts';
import type { Line } from './shape.ts';

type At = Pick<Link, 'space' | 'collection'>;
/** A value on its way into the cell of a line, as it was written down before it went out. */
export interface Put {
  /** The key of the line. */
  name: string;
  field: string;
  value: Json | null;
}
/** By field: in whose name it goes, and what. */
type Sent = Record<string, { run: string; value: Json | null }>;

const isSame = (a: Json | undefined, b: Json | undefined): boolean =>
  (isEmpty(a) && isEmpty(b)) || same(a, b);
const text = (sent: Sent): string | null => (Object.keys(sent).length === 0 ? null : JSON.stringify(sent));
const OF_LINE = 'WHERE space = ? AND collection = ? AND key = ? AND data IS NOT NULL';

const sentIn = (r: Reader, { space, collection }: At): { key: string; data: Values; sent: Sent }[] =>
  r
    .prepare(
      `SELECT key, data, sent FROM sheet_base
       WHERE space = ? AND collection = ? AND data IS NOT NULL AND sent IS NOT NULL ORDER BY key`,
    )
    .all([space, collection])
    .map((x) => ({
      key: String(x['key']),
      data: JSON.parse(String(x['data'])) as Values,
      sent: JSON.parse(String(x['sent'])) as Sent,
    }));

/** Before anything goes out, in the transaction that makes its run: whatever becomes of it, the cells may hold these now. */
export function noteSent(t: Tx, { space, collection }: At, run: string, puts: readonly Put[]): void {
  const find = t.prepare(`SELECT sent FROM sheet_base ${OF_LINE}`);
  const put = t.prepare(`UPDATE sheet_base SET sent = ? ${OF_LINE}`);
  for (const [name, all] of Map.groupBy(puts, (x) => x.name)) {
    const was = find.get([space, collection, name])?.['sent'];
    const sent = {
      ...(typeof was === 'string' ? (JSON.parse(was) as Sent) : {}),
      ...Object.fromEntries(all.map(({ field, value }) => [field, { run, value }])),
    };
    put.run([text(sent), space, collection, name]);
  }
}

/** What the lines hold by now, without what an Undo of the step before could bring back: the write came after that. */
function putHeld(t: Tx, { space, collection }: At, key: string, w: { data: Values; sent: Sent }): void {
  t.prepare(`UPDATE sheet_base SET data = ?, sent = ?, change_id = '', was = NULL ${OF_LINE}`).run([
    ...[JSON.stringify(w.data), text(w.sent), space, collection, key],
  ]);
}
/**
 * What this run has written stands in the cells, so the tracker is held against it from now on. Of a cell for which
 * `isThere` does not say so nobody knows it yet, and the next look at the sheet has the last word. Gives how many they are.
 */
export function takeSent(t: Tx, at: At, run: string, isThere: (put: Put) => boolean): number {
  let n = 0;
  for (const { key, data, sent } of sentIn(t, at)) {
    const ours = Object.entries(sent).filter(
      ([field, s]) => s.run === run && isThere({ name: key, field, value: s.value }),
    );
    if (ours.length === 0) continue;
    n += ours.length;
    putHeld(t, at, key, {
      data: ours.reduce((d, [field, { value }]) => withValues(d, { [field]: value }), data),
      sent: Object.fromEntries(Object.entries(sent).filter(([field]) => !ours.some(([f]) => f === field))),
    });
  }
  return n;
}
/** Nothing went out in the name of this run. */
export function dropSent(t: Tx, at: At, run: string, puts: readonly Put[] | null = null): void {
  const isOf = (name: string, field: string): boolean =>
    puts === null || puts.some((p) => p.name === name && p.field === field);
  for (const { key, sent } of sentIn(t, at)) {
    const left = Object.entries(sent).filter(([field, s]) => s.run !== run || !isOf(key, field));
    t.prepare(`UPDATE sheet_base SET sent = ? ${OF_LINE}`).run([
      ...[text(Object.fromEntries(left)), at.space, at.collection, key],
    ]);
  }
}
/** The sheet is the version of before, so nothing of it has come there. */
export const clearSent = (t: Tx, { space, collection }: At): void =>
  void t
    .prepare('UPDATE sheet_base SET sent = NULL WHERE space = ? AND collection = ? AND sent IS NOT NULL')
    .run([space, collection]);

/** The edit of this run, if it is known to have done all that it was to do, also when it was taken back since. */
function doneBy(r: Reader, run: string): string | null {
  const row = r
    .prepare(
      `SELECT id FROM doc_edits WHERE run_id = ? AND kind = 'in_place' AND state IN ('settled', 'undone')
         AND (online IS NULL OR (json_extract(online, '$.isPart') IS NOT 1
           AND json_extract(online, '$.isUnseen') IS NOT 1 AND json_extract(online, '$.notWritten') IS NULL))`,
    )
    .get([run]);
  return row === undefined ? null : String(row['id']);
}
/** The runs whose values are still open although their edits are done, as a stop came right after them. */
export const doneIn = (r: Reader, at: At): { run: string; editId: string }[] =>
  [...new Set(sentIn(r, at).flatMap(({ sent }) => Object.values(sent).map((s) => s.run)))].flatMap((run) => {
    const editId = doneBy(r, run);
    return editId === null ? [] : [{ run, editId }];
  });
/** Whether anything is known of an edit in the name of this run: it may have gone out. */
export const hasEdit = (r: Reader, run: string): boolean =>
  r.prepare('SELECT 1 FROM doc_edits WHERE run_id = ?').get([run]) !== undefined;

/**
 * Before a step, for what a stop has left open: the edit says that all of it was written, or the cell holds just that. Both
 * ways it is our own word there, and no edit of the sheet. True: the lines are known to hold something else than before.
 */
export function settleSent(t: Tx, at: At, lines: readonly Line[]): boolean {
  const open = sentIn(t, at);
  if (open.length === 0) return false;
  const now = new Map(lines.map((l) => [l.name, l.values]));
  const done = new Map<string, boolean>();
  for (const { key, data, sent } of open) {
    const ours = Object.entries(sent).filter(([field, { run, value }]) => {
      if (!done.has(run)) done.set(run, doneBy(t, run) !== null);
      const holds = now.get(key)?.[field];
      return done.get(run) === true || (holds !== undefined && isSame(holds, value));
    });
    if (ours.length === 0) continue;
    putHeld(t, at, key, {
      data: ours.reduce((d, [field, { value }]) => withValues(d, { [field]: value }), data),
      sent: {},
    });
  }
  clearSent(t, at);
  return true;
}
