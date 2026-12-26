import type { Json } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';
import type { Values } from '../trackers/types.ts';
import type { Link } from './link.ts';

/** What a line held at the last step, and the row that it became. */
export interface Entry {
  data: Values;
  recordId: string | null;
  /** The revision that the last step left. */
  rev: number;
  /** All that ever stood in the row came from this sheet. */
  isOwn: boolean;
}
type At = Pick<Link, 'space' | 'collection'>;

const entryOf = (v: { data: unknown; record_id: unknown; rev: unknown; is_own: unknown }): Entry => ({
  data: JSON.parse(String(v.data)) as Values,
  recordId: typeof v.record_id === 'string' ? v.record_id : null,
  ...{ rev: Number(v.rev), isOwn: v.is_own === 1 },
});

/** The lines of the last step by their keys. */
export const baseOf = (r: Reader, { space, collection }: At): Map<string, Entry> =>
  new Map(
    r
      .prepare(
        `SELECT key, data, record_id, rev, is_own FROM sheet_base
         WHERE space = ? AND collection = ? AND data IS NOT NULL ORDER BY key`,
      )
      .all([space, collection])
      .map((row) => [String(row['key']), entryOf(row as never)]),
  );

const isSame = (a: Entry, b: Entry): boolean =>
  a.recordId === b.recordId &&
  a.rev === b.rev &&
  a.isOwn === b.isOwn &&
  JSON.stringify(a.data) === JSON.stringify(b.data);

/** Notes what the lines hold now. Each entry that this changes keeps how it was, for the Undo of this one step. */
export function putBase(
  t: Tx,
  { space, collection }: At,
  w: { was: ReadonlyMap<string, Entry>; now: ReadonlyMap<string, Entry>; change: string; at: number },
): void {
  // What only an Undo of the step before could have needed.
  t.prepare('DELETE FROM sheet_base WHERE space = ? AND collection = ? AND data IS NULL').run([
    ...[space, collection],
  ]);
  const put = t.prepare(
    `INSERT INTO sheet_base (space, collection, key, data, record_id, rev, is_own, change_id, was, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
     ON CONFLICT (space, collection, key) DO UPDATE SET data = ?4, record_id = ?5, rev = ?6, is_own = ?7,
       change_id = ?8, was = ?9`,
  );
  for (const key of new Set([...w.was.keys(), ...w.now.keys()])) {
    const [was, now] = [w.was.get(key), w.now.get(key)];
    if (was !== undefined && now !== undefined && isSame(was, now)) continue;
    const of = now ?? was;
    if (of === undefined) continue;
    put.run([
      ...[space, collection, key, now === undefined ? null : JSON.stringify(now.data)],
      ...[of.recordId, of.rev, of.isOwn ? 1 : 0, w.change],
      ...[was === undefined ? null : JSON.stringify(was), w.at],
    ]);
  }
}

/**
 * How it was before this step, for each row that an Undo has brought back. A row that was changed since stays as it is, and
 * so does what is known of its line.
 */
export function putBack(t: Tx, { space, collection }: At, change: string): void {
  const rows = t
    .prepare(
      `SELECT b.key, b.was, b.record_id, r.rev,
         EXISTS (SELECT 1 FROM record_history h WHERE h.record_id = b.record_id AND h.change_id = b.change_id
           AND h.undone_by IS NULL) AS stands
       FROM sheet_base b LEFT JOIN records r ON r.id = b.record_id
       WHERE b.space = ? AND b.collection = ? AND b.change_id = ?`,
    )
    .all([space, collection, change]);
  const [drop, put] = [
    t.prepare('DELETE FROM sheet_base WHERE space = ? AND collection = ? AND key = ?'),
    t.prepare(
      `UPDATE sheet_base SET data = ?, record_id = ?, rev = ?, is_own = ?, was = NULL
       WHERE space = ? AND collection = ? AND key = ?`,
    ),
  ];
  for (const row of rows) {
    if (row['stands'] === 1) continue;
    const at = [space, collection, String(row['key'])];
    if (row['was'] === null) {
      drop.run(at);
      continue;
    }
    const was = JSON.parse(String(row['was'])) as unknown as Entry;
    // The Undo is a revision too, and it is nobody's own word.
    const rev = was.recordId === row['record_id'] && row['rev'] !== null ? Number(row['rev']) : was.rev;
    put.run([JSON.stringify(was.data as Json), was.recordId, rev, was.isOwn ? 1 : 0, ...at]);
  }
}
