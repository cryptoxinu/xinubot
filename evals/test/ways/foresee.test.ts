import assert from 'node:assert/strict';
import { test } from 'node:test';
import { waysLab } from '../../../daemon/test/ways/support/lab.ts';
import { type Tally, tally } from '../../ways/foresee.ts';
import { type Kind, EXAMPLES, OWNERS, live, tasksOf } from '../../ways/owner.ts';

const share = (t: Tally): number => t.right / t.of;
const percent = (n: number): string => `${Math.round(n * 100)} %`;

/** Of all decisions that thirty examples can teach. */
const WITH_AT_LEAST = 0.8;
const BETTER_BY = 0.3;
const MISLED_AT_MOST = 0.1;

test('ways.foresee: after 30 examples a bot decides as the owner would, and without them it cannot', (t) => {
  const sum = new Map<Kind, { with: Tally; without: Tally }>();
  for (const owner of OWNERS) {
    const s = waysLab(t);
    live(s, owner);
    for (const [kind, one] of tally(s, tasksOf(owner))) {
      const all = sum.get(kind);
      const add = (a: Tally, b: Tally): Tally => ({
        ...{ right: a.right + b.right, of: a.of + b.of, misled: a.misled + b.misled },
      });
      const { with: w, without: o } = one;
      sum.set(kind, all === undefined ? one : { with: add(all.with, w), without: add(all.without, o) });
    }
  }
  const whole = (side: 'with' | 'without', kinds: Kind[]): Tally =>
    kinds
      .flatMap((k) => sum.get(k)?.[side] ?? [])
      .reduce((a, b) => ({ right: a.right + b.right, of: a.of + b.of, misled: a.misled + b.misled }), {
        ...{ right: 0, of: 0, misled: 0 },
      });
  const kinds = [...sum.keys()];
  const taught = kinds.filter((k) => k !== 'gap');
  for (const k of kinds)
    t.diagnostic(
      `${k}: ${percent(share(whole('with', [k])))} with, ${percent(share(whole('without', [k])))} without`,
    );
  const [mine, bare] = [whole('with', taught), whole('without', taught)];
  t.diagnostic(
    `${OWNERS.length} owners, ${EXAMPLES} examples each, ${mine.of} decisions: ${percent(share(mine))} with, ` +
      `${percent(share(bare))} without, ${mine.misled} misled`,
  );
  assert.ok(share(mine) >= WITH_AT_LEAST, `only ${percent(share(mine))} as the owner would`);
  assert.ok(share(mine) - share(bare) >= BETTER_BY, `no better than without: ${percent(share(bare))}`);
  assert.ok(mine.misled / mine.of <= MISLED_AT_MOST, `${mine.misled} of ${mine.of} against the owner`);
  // What nobody showed is not claimed to be known.
  assert.equal(whole('with', ['gap']).misled, 0);
});
