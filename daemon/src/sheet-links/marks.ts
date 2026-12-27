import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';
import type { Link } from './link.ts';

type At = Pick<Link, 'space' | 'collection'>;
/** A revision of a value, and the words that its cell showed then. Without them no tap can put the value there. */
export interface Mark {
  rev: number;
  cell?: string;
}
/** What does not go out of a line by itself. */
export interface Marks {
  /** The revision of the row when the line was first held against it. What was different then is no edit of the tracker. */
  since?: number;
  /** By field: the owner knows that this value stays in the tracker. */
  told?: Record<string, Mark>;
  /** By field: they want it in the cell all the same. */
  over?: Record<string, Mark>;
}

export const marksOf = (r: Reader, { space, collection }: At): Map<string, Marks> =>
  new Map(
    r
      .prepare(
        'SELECT key, marks FROM sheet_base WHERE space = ? AND collection = ? AND data IS NOT NULL AND marks IS NOT NULL',
      )
      .all([space, collection])
      .map((x) => [String(x['key']), JSON.parse(String(x['marks'])) as Marks]),
  );
function put(t: Tx, { space, collection }: At, all: ReadonlyMap<string, Marks>): void {
  const row = t.prepare('UPDATE sheet_base SET marks = ? WHERE space = ? AND collection = ? AND key = ?');
  for (const [key, marks] of all) row.run([JSON.stringify(marks), space, collection, key]);
}

/** These lines are held against their rows for the first time. */
export const beginAt = (t: Tx, at: At, revs: ReadonlyMap<string, number>): void =>
  put(t, at, new Map([...revs].map(([key, since]) => [key, { since }])));
/** From now on both sides go into each other, so all that is different by now is none of it. */
export function beginNow(t: Tx, at: At): void {
  const rows = t
    .prepare(
      `SELECT b.key, r.rev FROM sheet_base b JOIN records r ON r.id = b.record_id
       WHERE b.space = ? AND b.collection = ? AND b.data IS NOT NULL`,
    )
    .all([at.space, at.collection]);
  beginAt(t, at, new Map(rows.map((x) => [String(x['key']), Number(x['rev'])])));
}

interface Of {
  name: string;
  field: string;
  mark: Mark;
}
/** The owner is told of these. What they had said while the cell held something else is over with it. */
export function noteTold(t: Tx, at: At, all: readonly Of[]): void {
  const now = marksOf(t, at);
  const next = new Map<string, Marks>();
  for (const { name, field, mark } of all) {
    const was = next.get(name) ?? now.get(name) ?? {};
    const over = Object.fromEntries(Object.entries(was.over ?? {}).filter(([f]) => f !== field));
    next.set(name, { ...was, told: { ...was.told, [field]: mark }, over });
  }
  put(t, at, next);
}
/** The owner wants what they were told of in the cells. */
export function wantTold(t: Tx, at: At): void {
  const next = new Map(
    [...marksOf(t, at)].map(([key, marks]): [string, Marks] => {
      const told = Object.entries(marks.told ?? {}).filter(([, { cell }]) => cell !== undefined);
      return [key, { ...marks, over: { ...marks.over, ...Object.fromEntries(told) } }];
    }),
  );
  put(t, at, next);
}
