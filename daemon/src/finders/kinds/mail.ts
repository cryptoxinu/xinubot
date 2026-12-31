import { says } from '../text.ts';
import type { NoticedKind } from '../types.ts';
import { inOwnMail, waitsForYou } from './people.ts';
import { type Guess, type Read, sentencesFor } from './read.ts';
import { fromSender } from './companies.ts';

export { type Kept, filesOf, keptBy, linksOf } from './people.ts';
export { type Guess, type Read, houseOf, ownDomain, provenHouse } from './read.ts';
export { hasArrived, isCancelled, isReceiptOf } from './companies.ts';

/** Everything that one mail could be about. */
export const guessesIn = (r: Read): Guess[] => [...inOwnMail(r), ...waitsForYou(r), ...fromSender(r)];

const MOST_LINES = 14;
const TELLING = [
  ...(['commit', 'request', 'asks', 'due', 'amount_due', 'due_none', 'bill', 'renews', 'charged'] as const),
  ...(['expires', 'arrives', 'parcel', 'request_none'] as const),
];
/** What a judge reads of a mail: its first sentences and those that say most, in the order in which they stand there. */
export function linesFor(r: Read): string[] {
  const all = sentencesFor(r);
  if (all.length <= MOST_LINES) return all;
  const telling = all.flatMap((s, n) => (/\?/.test(s) || TELLING.some((x) => says(x, s)) ? [n] : []));
  const some = new Set([...new Set([0, 1, 2, ...telling, ...all.keys()])].slice(0, MOST_LINES));
  return all.filter((_, n) => some.has(n));
}
/** Those of one mail that are a matter between two people, and those of which one mail tells one at most. */
export const isOfPeople = (kind: NoticedKind): boolean =>
  kind === 'promise' || kind === 'no_answer' || kind === 'waits_for_you';
