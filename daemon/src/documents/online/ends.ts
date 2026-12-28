import type { JsonObject } from '@xinu/proto';
import type { LookedUp } from '../../engine/types.ts';
import { short } from '../answer.ts';
import type { Compared } from '../same.ts';
import type { Strayed } from './expected.ts';

/**
 * What alone of an edit was looked at. `own`: the places that it was to write, as nobody has the sheet any more that it was
 * planned on, so what became of the rows beside them is not known.
 */
export type SeenOf = Compared | 'own';
/** What an edit has done beside its own work, by the names of the rows. */
export type StrayedInto = Pick<Strayed, 'hit' | 'misplaced' | 'notKnown'>;

/** What is known of an edit at a service, as its row keeps it. */
export interface End {
  /** What did not hold what was written, when it was read again. */
  notWritten?: readonly string[];
  /** Not all of it is as it was to be: the service has said so, or it has hit something else. */
  isPart?: boolean;
  compared?: SeenOf;
  strayed?: StrayedInto;
}

const [MOST_NAMED, LONGEST] = [20, 300];
/** As many of the names as an answer, a receipt and a card can carry. Null: there is nothing to name. */
export function strayedInto({ hit, misplaced, notKnown }: StrayedInto): StrayedInto | null {
  if (hit.length + misplaced.length + notKnown.length === 0) return null;
  const some = (all: readonly string[]): string[] => all.slice(0, MOST_NAMED).map((x) => short(x, LONGEST));
  return { hit: some(hit), misplaced: some(misplaced), notKnown: some(notKnown) };
}

/** The end of an edit for the engine, with all in its receipt that the answer of the tool would have said of it. */
export function endOf({ notWritten = [], isPart = false, compared, strayed }: End): LookedUp {
  const isLess = isPart || notWritten.length > 0;
  const named = Object.entries(strayed ?? {}).filter(([, all]) => all.length > 0);
  if (named.length === 0 && compared === undefined) return isLess ? 'in_part' : 'applied';
  const ref: JsonObject = {
    ...(isLess ? { part: true } : {}),
    ...(compared === undefined ? {} : { compared }),
    ...Object.fromEntries(named),
  };
  return { state: 'applied', ref };
}
