import type { Day } from './dates.ts';
import { NONE_VALUE, SAID_OF, factOf, inDoubt } from './ledger.ts';
import { duringPause } from './pauses.ts';
import { shownKey, spoken } from './predicates.ts';
import { unanswered } from './retrieve/unsettled.ts';
import { lineOf, tiesOf } from './rivals.ts';
import { HIDDEN, plain } from './tombstones.ts';
import type { Fact, Reader } from './types.ts';

/** What counts for one thing at this moment. */
export interface Standing {
  /** The newest of what was said of it and holds already. */
  f: Fact;
  /**
   * Something else was said of it too, and nobody has settled which of the two holds, or it is back only because what
   * had ended it was forgotten.
   */
  isOpen: boolean;
}

/**
 * What counts now for a key, and whether that is settled: the one answer for whoever reads a value outside recall. The
 * second of two values that may not both hold stands under a key of its own, so a plain key alone finds the older one.
 * One entry for each thing that has such a key, the newest first; more than one is no doubt but several things. What
 * `fits` leaves out is never given, and is a doubt all the same. `today`: what holds only from a later day does not count yet.
 */
export function standingOf(
  r: Reader,
  q: { subject: string; key: string; today: Day | null; fits?: (f: Fact) => boolean },
): Standing[] {
  const { fits = () => true } = q;
  const key = spoken(q.key).toLowerCase();
  const refs = r
    .prepare(
      `SELECT id, predicate FROM facts WHERE valid_to IS NULL AND subject = ? COLLATE NOCASE AND id NOT IN (${HIDDEN})`,
    )
    .all([q.subject])
    .filter((x) => spoken(String(x['predicate'])).toLowerCase() === key)
    .map((x) => String(x['id']));
  const seen = new Set<string>();
  const found = refs.flatMap((ref) => {
    if (seen.has(ref)) return [];
    const line = lineOf(r, ref);
    for (const id of line) seen.add(id);
    const later = new Set(
      tiesOf(r, line).flatMap((t) =>
        t.from !== null && (q.today === null || t.from > q.today) ? t.newer : [],
      ),
    );
    const sides = sidesOf(r, line).filter(({ f }) => !later.has(f.id));
    // A sentence that something is over is a doubt about it, and no value.
    const first = sides.find(({ f }) => !isSaidOf(f) && fits(f));
    if (first === undefined) return [];
    const isOther = ({ f }: Side): boolean => plain(f.value) !== plain(first.f.value);
    const isBack = inDoubt(r, [first.f.id]).size > 0;
    return [{ ...first, isOpen: isBack || sides.some(isOther) || unanswered(r, line).length > 0 }];
  });
  return found.sort(newest).map(({ f, isOpen }) => ({
    f:
      q.today !== null && f.predicate.startsWith('medication/')
        ? { ...f, value: duringPause(r, f.id, f.value, q.today) }
        : f,
    isOpen,
  }));
}

const isSaidOf = (f: Fact): boolean => shownKey(f.predicate).toLowerCase() === SAID_OF;
interface Side {
  f: Fact;
  said: number;
}
const newest = (a: Side, b: Side): number => b.said - a.said || b.f.n - a.f.n;
/** The rows among these that hold and say something, the newest first. */
const sidesOf = (r: Reader, ids: readonly string[]): Side[] =>
  r
    .prepare(
      `SELECT f.*, m.created_at AS said FROM json_each(?) j JOIN facts f ON f.id = j.value
         LEFT JOIN messages m ON m.id = f.source_msg
       WHERE f.valid_to IS NULL AND f.value <> '${NONE_VALUE}' AND f.id NOT IN (${HIDDEN})`,
    )
    .all([JSON.stringify(ids)])
    .map((x) => ({ f: factOf(x), said: Number(x['said'] ?? x['created_at']) }))
    .sort(newest);

/** May a reader use this particular row without mentioning a doubt? A later or hidden side cannot stand in for it. */
export function isSettled(r: Reader, row: Pick<Fact, 'subject' | 'predicate' | 'id'>, today: Day): boolean {
  const { subject, predicate: key, id } = row;
  const [here] = standingOf(r, { subject, key, today, fits: (f) => f.id === id });
  return here !== undefined && !here.isOpen;
}
