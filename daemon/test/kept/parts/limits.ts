import assert from 'node:assert/strict';
import type { UsageReport } from '../../../src/engine/types.ts';
import type { Part, World } from '../part.ts';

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
    return { spentMicro, ceilingMicro };
  },
  async tries(w, { spentMicro, ceilingMicro }) {
    const now = await month(w);
    assert.equal(now.ceilingMicro, ceilingMicro, 'the limit is another one');
    assert.ok(now.spentMicro >= Number(spentMicro), 'what was spent is forgotten');
  },
};
