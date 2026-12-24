/**
 * What is kept without being told to (R-305). A person says things; some they would expect a bot to know later, some is
 * chatter. A writer, standing in for the model, notes an expected thing with a given chance each time it reads it and
 * takes chatter for something lasting with another. Code then decides: a row at once, a question to the owner, or
 * nothing. So the figures say what the design makes of a writer of that quality.
 */
import { Rng } from '../rng.ts';
import type { ScopeSet } from './set.ts';

export type Way = 'as_written' | 'kept_by_itself';
export interface Keeper {
  /** Chance that one reading notes a thing a person would expect to be kept. */
  notes: number;
  /** Chance that one reading takes a line of chatter for something lasting. */
  chatter: number;
}
export interface Said {
  /** A person would expect it to be known later. False: chatter. */
  expected: boolean;
  /** It holds a phrase such as "remember that". */
  flagged: boolean;
  /** The words name subject and predicate themselves, as L12 rule 6 asked before a fact was believed at once. */
  strict: boolean;
  /** The session has read text from outside. */
  untrusted: boolean;
  /** It gives a new value for something the owner said before. */
  changes: boolean;
}
export interface Kept {
  /** Of the expected things said without a phrase: a row in force, with no act of the owner. */
  byItself: number[];
  /** The same for those said with a phrase. */
  whenTold: number[];
  /** Questions and waiting proposals for each 100 things said. */
  asked: number;
  /** Rows in force that are chatter, for each 100 rows. */
  rubbish: number;
  /** A changed value that stands beside the old one instead of replacing it, for each 100 changes. */
  doubled: number;
}

/** The same statements as the scope set, with what code can see of each, and as much chatter again. */
export function saidOf(set: ScopeSet, seed: number): Said[] {
  const rng = new Rng(seed + 1000);
  const said: Said[] = [];
  for (const s of set.statements) {
    const untrusted = rng.next() < 0.1;
    said.push({
      expected: true,
      flagged: s.flagged,
      strict: rng.next() < 0.5,
      untrusted,
      changes: rng.next() < 0.1,
    });
    said.push({ expected: false, flagged: false, strict: rng.next() < 0.1, untrusted, changes: false });
  }
  return said;
}

export function keep(said: readonly Said[], way: Way, k: Keeper, seed = 3): Kept {
  const rng = new Rng(seed);
  const out: Kept = { byItself: [], whenTold: [], asked: 0, rubbish: 0, doubled: 0 };
  let rows = 0;
  let chatter = 0;
  let changes = 0;
  for (const s of said) {
    const chance = s.expected ? k.notes : k.chatter;
    // As written: one reading, by the capture call for a phrase and by the digest for the rest. Now: the pass after the
    // owner's turn, and at the end of the session a second reading of what has no row yet.
    const noted = rng.next() < chance || (way === 'kept_by_itself' && rng.next() < chance);
    let row = false;
    let asks = false;
    if (noted && way === 'as_written') {
      // Rule 6: believed at once only when the words carry subject and predicate and the session is clean.
      row = s.strict && !s.untrusted;
      asks = !row;
    } else if (noted) {
      // In doubt it is kept. A question only where outside text may have steered a change of what the owner said.
      asks = s.untrusted && s.changes;
      row = !asks;
    }
    if (s.expected) (s.flagged ? out.whenTold : out.byItself).push(+row);
    if (asks) out.asked++;
    if (row) rows++;
    if (row && !s.expected) chatter++;
    if (s.expected && s.changes) {
      changes++;
      // As written, a change found by the digest was a new row of the bot beside the space's old one.
      if (row && way === 'as_written' && !s.flagged) out.doubled++;
    }
  }
  out.asked = (100 * out.asked) / said.length;
  out.rubbish = (100 * chatter) / Math.max(1, rows);
  out.doubled = (100 * out.doubled) / Math.max(1, changes);
  return out;
}
