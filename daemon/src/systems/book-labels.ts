/**
 * Where the labels of what a system keeps stand, as names and as conditions in SQL. Nothing is imported here: the purge and the
 * systems both read it, and each of them reads the other.
 */

/** Beside the state of a step: those of all that it was made from. */
export const KEPT_STREAM = 'state_labels';
/** Before the name of a book on paper: those of the runs that wrote in it. A state that is saved later adds nothing to them. */
export const BOOK_STREAM = 'book_labels:';

/** The system of a step, or of a book, by the beginning of a key in `cursors`. Null: it is of none. */
export function systemOfCursor(key: string): { bot: string; slug: string } | null {
  const [, bot, slug] = /^aut:([^/:]+)\/sys-([^:]+)-[a-z0-9]*:/.exec(key) ?? [];
  return bot === undefined || slug === undefined ? null : { bot, slug };
}
/** Whether a row of `cursors` is of a step of this system: `sys-a-b` is a step of `a`, and `sys-a-b-c` one of `a-b`. */
const isStepOf = (account: string, system: string): string => {
  const start = `'aut:' || ${system}.bot || '/sys-' || ${system}.slug || '-`;
  return `(${account} GLOB ${start}*' AND ${account} NOT GLOB ${start}*-*')`;
};
/** Whether `cursor` has the labels of the book in which the row `x` of an order or a price stands. */
const isOfBook = (cursor: string, x: string): string =>
  `(${cursor}.account_id = 'aut:' || ${x}.bot || '/sys-' || ${x}.slug || '-'
    AND ${cursor}.stream = '${BOOK_STREAM}' || ${x}.book)`;
/**
 * Whether `cursor` has the labels that say whose the book of `x` is. One from before books had labels of their own has those
 * of all that its system keeps, as nobody can tell any more which of them it was made with.
 */
const isBehindBook = (cursor: string, x: string): string =>
  `(${isOfBook(cursor, x)} OR (${cursor}.stream = '${KEPT_STREAM}' AND ${isStepOf(`${cursor}.account_id`, x)}
    AND NOT EXISTS (SELECT 1 FROM cursors own WHERE ${isOfBook('own', x)})))`;

/** Whether a row of `cursors` holds labels of either kind. */
export const holdsLabels = (cursor: string): string =>
  `(${cursor}.stream = '${KEPT_STREAM}' OR ${cursor}.stream GLOB '${BOOK_STREAM}*')`;

const REFS = '(SELECT value FROM json_each(?1))';
/** Every order and price, by its ref in a purge. */
const WRITTEN = `(SELECT 'sor:' || rowid AS ref, bot, slug, book FROM system_orders
  UNION ALL SELECT 'smk:' || rowid, bot, slug, book FROM system_marks)`;
/** The labels beside these states. They stay where a book has no others. */
export const LABELS_OF_STATES = `SELECT 'cur:' || c.account_id || ':${KEPT_STREAM}' AS ref FROM cursors c
  WHERE c.stream = '${KEPT_STREAM}' AND 'cur:' || c.account_id || ':state' IN ${REFS}
    AND NOT EXISTS (SELECT 1 FROM ${WRITTEN} w WHERE ${isBehindBook('c', 'w')})`;
/** The labels of the books of which nothing stays. */
export const LABELS_OF_BOOKS = `SELECT 'cur:' || c.account_id || ':' || c.stream AS ref FROM cursors c
  WHERE c.stream GLOB '${BOOK_STREAM}*'
    AND EXISTS (SELECT 1 FROM ${WRITTEN} w WHERE ${isOfBook('c', 'w')} AND w.ref IN ${REFS})
    AND NOT EXISTS (SELECT 1 FROM ${WRITTEN} w WHERE ${isOfBook('c', 'w')} AND w.ref NOT IN ${REFS})`;
/** What stands in a book whose labels go: without them it would pass for nobody's. */
export const withItsLabels = (table: string, ref: string): string =>
  `SELECT ref FROM (
     WITH gone AS MATERIALIZED (SELECT k.account_id, k.stream FROM cursors k
       WHERE ${holdsLabels('k')} AND 'cur:' || k.account_id || ':' || k.stream IN ${REFS})
     SELECT ${ref} AS ref FROM gone JOIN ${table} x ON ${isBehindBook('gone', 'x')})`;
