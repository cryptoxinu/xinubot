import type { Indexer } from '../memory/indexer.ts';
import type { Clock, RedactKind } from '../ports.ts';
import { placeholder } from '../redact/patterns.ts';
import { type Swap, swapped } from '../redact/withheld.ts';
import type { BlobStore, Row, Tx } from '../store/index.ts';
import type { StaysKind } from './withdraw-signed.ts';
import { isSame, parsed } from './withdraw-values.ts';

/* What the entries of a space share: where a table is looked through, and how its rows are written anew (R-545). */

export interface Parts {
  t: Tx;
  blobs: Pick<BlobStore, 'dropNow'>;
  indexer: Pick<Indexer, 'put'> | null;
  clock: Clock;
  space: string;
  /** The conversation in which the value was given. */
  threadId: string;
  tombstone: string;
  /** The conversations in which the words stood. */
  threads: readonly string[];
  /** Changes that devices must pick up even outside these conversations. */
  seqs: number[];
  reworded: string[];
}
/** `stays`: what has the words and keeps them, of which the owner is told. `least`: what goes whenever a thing was written. */
export type Changing = Parts & { stays: StaysKind[]; least: readonly Swap[]; chats: Set<string> };
export interface OfSpace {
  columns: readonly string[];
  /** The column that names a file with words. */
  file?: string;
  /** The row is `x`, and the conversation that it came from `th`. */
  from: string;
  space: string;
  at: string;
  change: (p: Changing, x: Row, swaps: readonly Swap[]) => void;
}

/** For what can still be written anew. */
export const LATEST = String(Number.MAX_SAFE_INTEGER);
export const NO_TALK = 'LEFT JOIN threads th ON 0';
/** For what counts in every space: it is looked at with this one. */
export const EACH_SPACE = 'JOIN (SELECT DISTINCT space FROM threads) k';
/** Writes these columns of a row without the words, and gives those that are others now. */
export function rewrite(
  t: Tx,
  table: string,
  x: Row,
  columns: readonly string[],
  swaps: readonly Swap[],
): string[] {
  return columns.filter((column) => {
    const old = x[column];
    if (typeof old !== 'string') return false;
    const isJson = JSONS.has(`${table}.${column}`);
    const next = isJson ? JSON.stringify(swapped(parsed(old), swaps, { whole: 'all' })) : swapped(old, swaps);
    if (isJson ? isSame(parsed(next), parsed(old)) : next === old) return false;
    t.prepare(`UPDATE ${table} SET ${column} = ? WHERE rowid = ?`).run([next, Number(x['n'])]);
    return true;
  });
}
const JSONS: ReadonlySet<string> = new Set([
  ...['wiki_pages.aliases', 'wiki_sources.ref', 'telegram_messages.attachment', 'house_groups.members'],
  ...['imports.report', 'entities.card_names', 'errands.outcome', 'errand_lines.source'],
  ...['calls.request', 'calls.sheet', 'calls.looked', 'call_ins.caller', 'call_talks.agreed'],
  ...['call_talks.left_open', 'call_promises.event'],
  'apple_lists.snapshot',
  ...['import_parts.report', 'aims.what', 'aims.before', 'meetings.notes'],
]);

export const KIND: RedactKind = 'password';
/** For what every space can read: nothing in the place of the words may tell the name of an item of one space. */
export const neutral = (swaps: readonly Swap[]): Swap[] =>
  swaps.map((s) => ({ ...s, standIn: placeholder(KIND), item: '' }));
