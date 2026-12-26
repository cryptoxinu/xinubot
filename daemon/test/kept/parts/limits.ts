import assert from 'node:assert/strict';
import type { UsageReport } from '../../../src/engine/types.ts';
import type { Part, World } from '../part.ts';

/** Paid in advance to the maker of the model. */
const PAID = 7_000_000;

const month = async ({ d }: World): Promise<UsageReport['limits'][number]> => {
  const { limits: all } = (await d.phone.call('GET', '/usage')) as unknown as UsageReport;
  return all.find((l) => l.limit === 'month') ?? assert.fail('there is no limit for the month');
};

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
};
