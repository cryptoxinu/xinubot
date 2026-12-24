import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Bystander, cutStart, fillBoth, places, untouched } from '../isolation/support/cases.ts';
import { twoInstallations } from '../isolation/support/installation.ts';
import { ACTS } from '../isolation/support/interrupt.ts';

test('isolation-long.starts: one is cut at every step of its start, and the other works through all of them', async (t) => {
  const pair = await twoInstallations(t);
  await fillBoth(pair);
  // The same stream of A from the first cut to the last.
  const beside = new Bystander(pair.a);
  for (const step of ACTS.start) {
    await t.test(step, async () => {
      assert.deepEqual(await untouched([pair.a], () => cutStart(pair, step, beside)), []);
    });
  }
  await t.test('nothing went over in all that time', async () => {
    assert.deepEqual((await places(pair)).findings, []);
  });
});
