import assert from 'node:assert/strict';
import type { JsonObject } from '@xinu/proto';
import type { UsageReport } from '../../../src/engine/types.ts';
import type { Part, World } from '../part.ts';

/** Paid in advance to the maker of the model. */
const PAID = 7_000_000;

const inForce = async ({ d }: World): Promise<UsageReport['limits']> =>
  ((await d.phone.call('GET', '/usage')) as unknown as UsageReport).limits;
const month = async (w: World): Promise<UsageReport['limits'][number]> =>
  (await inForce(w)).find((l) => l.limit === 'month') ?? assert.fail('there is no limit for the month');

/** After a way back, before the owner has signed anything: which limits count. `returns` judges it. */
export async function limitsBeforeSigned(w: World, found: Record<string, JsonObject>): Promise<void> {
  const its = found[limits.name];
  if (its !== undefined) its['unsigned'] = (await inForce(w)).map((l) => l.limit);
}

/** What was spent stays spent, and the limit that the owner signed still stands. */
export const limits: Part = {
  ...{ name: 'limits', letter: 'd' },
  async put(w) {
    const { spentMicro, ceilingMicro } = await month(w);
    assert.ok(spentMicro > 0 && spentMicro < ceilingMicro);
    await w.d.phone.change('POST', '/prices', {
      entry: { kind: 'credit', provider: 'fake', loadedMicro: PAID },
    });
    return { spentMicro, ceilingMicro };
  },
  async tries(w, { spentMicro, ceilingMicro }) {
    const now = await month(w);
    assert.equal(now.ceilingMicro, ceilingMicro, 'the limit is another one');
    const { credits } = await w.d.phone.call('GET', '/prices');
    assert.match(JSON.stringify(credits), new RegExp(String(PAID)), 'what was paid in advance is forgotten');
    assert.ok(now.spentMicro >= Number(spentMicro), 'what was spent is forgotten');
  },
  /** They want to spend less from now on, and some of it is spent. */
  async between(w, { spentMicro, ceilingMicro }) {
    const { d } = w;
    const lower = Math.floor(Number(ceilingMicro) / 2);
    const authority = d.phone.own({ kind: 'limit', limit: 'month', ceilingMicro: lower });
    await d.phone.change('POST', '/limits/raise', { authority: authority as unknown as JsonObject });
    const now = await month(w);
    assert.equal(now.ceilingMicro, lower);
    assert.ok(now.spentMicro > Number(spentMicro), 'nothing was spent in the later build');
    return { ceilingMicro: lower };
  },
  /** The older data knows of neither, so it says so, and spends nothing before the owner has signed a limit again. */
  async returns(w, found) {
    const { unsigned } = found;
    if (unsigned !== undefined)
      assert.deepEqual(unsigned, [], 'a limit of before counts without a new signature');
    await limits.tries(w, found);
    const said = w.d.rows(
      "SELECT body FROM cards WHERE kind = 'notice' AND json_extract(body, '$.code') = 'spend_unsure'",
    );
    assert.equal(said.length, 1, 'the owner is not told that some of it is not known');
  },
};
