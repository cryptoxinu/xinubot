import type { Pattern, Values } from '../trackers/types.ts';
import { sameKey } from '../trackers/values.ts';
import LOOK_ALIKES from './look-alikes.json' with { type: 'json' };
import { type Reading, readBy, readings } from './patterns.ts';

/** The mark that code gives an entry says nothing of what happened. */
export const MARK = 'ref';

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
    const read = readBy(p, sentence, how);
    return (
      read !== null && isSameEntry(read, row, how) && !LOOK_ALIKES.some((x) => readings(p, x, how).length > 0)
    );
  });
