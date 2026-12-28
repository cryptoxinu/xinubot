import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Limits, limitsNow } from '../../src/connectors/shared/limits.ts';

const DAY = 24 * 60 * 60_000;

/** On which of these days a quiet check tells of the limit. */
function told(days: readonly { day: number; stands: boolean }[]): number[] {
  let before: { at: number; limits: Limits } | null = null;
  const out: number[] = [];
  for (const { day, stands } of days) {
    const at = 1_800_000_000_000 + day * DAY;
    const { limits, isNew } = limitsNow(before, stands ? ['cut'] : [], at);
    if (isNew) out.push(day);
    before = { at, limits };
  }
  return out;
}
const on = (day: number) => ({ day, stands: true });
const off = (day: number) => ({ day, stands: false });

test('limits.once: a limit is told once, also when it comes and goes, and again when it was gone for a week', () => {
  assert.deepEqual(told([on(0), on(1), on(2), on(9)]), [0]);
  assert.deepEqual(told([on(0), off(1), on(2), off(5), on(8)]), [0]);
  assert.deepEqual(told([on(0), on(30), on(60)]), [0], 'a check that runs once a month');
  assert.deepEqual(told([on(0), off(1), off(8), on(9)]), [0, 9]);
});

test('limits.each: another limit is news beside one that is known', () => {
  const first = limitsNow(null, ['cut'], DAY);
  assert.equal(limitsNow({ at: DAY, ...first }, ['cut', 'unread'], 2 * DAY).isNew, true);
  assert.deepEqual(limitsNow(null, [], DAY), { limits: {}, isNew: false });
});
