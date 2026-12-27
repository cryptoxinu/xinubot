import type { Pattern, Values } from '../trackers/types.ts';
import { sameKey } from '../trackers/values.ts';
import LOOK_ALIKES from './look-alikes.json' with { type: 'json' };
import { MARK } from './mark.ts';
import { type Reading, readBy, readings } from './patterns.ts';

/** Whether two rows say the same, without the marks of code. A day that is not said is this one. */
export function isSameEntry(a: Values, b: Values, { fields, today }: Reading): boolean {
  const day = fields.find((f) => f.type === 'date')?.name;
  const held = (v: Values, f: string) => v[f] ?? (f === day ? today : null);
  return fields.every(({ name }) => name === MARK || sameKey(held(a, name), held(b, name)));
}

/**
 * The patterns that hold (rule 54): each reads the owner's own sentence into the very row that was made of it, and none of
 * the sentences that only sound like an entry.
 */
export const proved = (
  patterns: readonly Pattern[],
  { sentence, row, how }: { sentence: string; row: Values; how: Reading },
): Pattern[] =>
  patterns.filter((p) => {
    const read = readBy(p, sentence, vouched(how, row));
    // Whatever stands in a tracker by now, a pattern that would take one of these for an entry is none.
    const any: Reading = { ...how, isTheirs: () => true };
    return (
      read !== null && isSameEntry(read, row, how) && !LOOK_ALIKES.some((x) => readings(p, x, any).length > 0)
    );
  });

/** Whoever has made this row of the sentence, and is no code, has said with it that its names are the owner's things. */
export const vouched = (how: Reading, row: Values): Reading => ({
  ...how,
  isTheirs: (field, name) => sameKey(row[field], name) || how.isTheirs?.(field, name) !== false,
});
