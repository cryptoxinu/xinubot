import type { Labels } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { stateAccount } from '../scheduler/occurrences.ts';
import type { Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { NONE } from '../tools/labels.ts';
import { BOOK_STREAM, KEPT_STREAM } from './book-labels.ts';
import { automationSlug } from './manifest.ts';
import type { SystemId } from './rows.ts';

/** What stands in all that the steps of a system hand on to each other and to later versions: their states and the book. */
export interface Kept {
  labels: Labels;
  /** Something of the owner's was given to a step that kept something. */
  isTheirs: boolean;
}
const NOTHING: Kept = { labels: NONE, isTheirs: false };
const both = (a: Kept, b: Kept): Kept => ({
  labels: unionLabels(a.labels, b.labels),
  isTheirs: a.isTheirs || b.isTheirs,
});

/** Of a book, where no step stands. */
const startOf = ({ bot, slug }: SystemId): string => stateAccount({ bot, slug: automationSlug(slug, '') });

/**
 * Of all its steps and its books together, for each step is given what the others have saved, and the book. One that is gone
 * counts too.
 */
export function keptOf(r: Reader, id: SystemId): Kept {
  const start = startOf(id);
  return (
    r
      .prepare(
        `SELECT account_id, position FROM cursors WHERE (account_id GLOB ?1 || '*' AND stream = '${KEPT_STREAM}')
           OR (account_id = ?1 AND stream GLOB '${BOOK_STREAM}*')`,
      )
      .all([start])
      // `sys-a-b` is a step of `a`, and `sys-a-b-c` one of `a-b`.
      .filter((x) => /^[a-z0-9]*$/.test(String(x['account_id']).slice(start.length)))
      .map((x) => JSON.parse(String(x['position'])) as Kept)
      .reduce(both, NOTHING)
  );
}
const PUT = 'INSERT OR REPLACE INTO cursors (account_id, stream, position, created_at) VALUES (?, ?, ?, ?)';
/**
 * In the transaction in which a step saves its state. It only ever grows: what a step writes now can come from anything that
 * was kept before.
 */
export function markKept(t: Tx, id: SystemId, step: string, more: Kept, now: number): void {
  t.prepare(PUT).run([
    ...[stateAccount({ bot: id.bot, slug: automationSlug(id.slug, step) }), KEPT_STREAM],
    ...[JSON.stringify(both(keptOf(t, id), more)), now],
  ]);
}
/**
 * In the transaction in which a run writes in this book. `by`: all that the run was given, with what was kept before it. What
 * is saved later has no part in the book, so a book that was made of nobody's things stays nobody's.
 */
export function markBook(t: Tx, id: SystemId, book: string, by: Kept, now: number): void {
  const at = [startOf(id), `${BOOK_STREAM}${book}`];
  const row = t.prepare('SELECT position FROM cursors WHERE account_id = ? AND stream = ?').get(at);
  const was = row === undefined ? NOTHING : (JSON.parse(String(row['position'])) as Kept);
  t.prepare(PUT).run([...at, JSON.stringify(both(was, by)), now]);
}
