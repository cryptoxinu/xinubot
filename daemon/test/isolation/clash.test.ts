import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clash, fillBoth, untouched } from './support/cases.ts';
import { twoInstallations } from './support/installation.ts';

test('isolation.hermetic, clash: led to the data or the port of the other one, a daemon stops and touches nothing', async (t) => {
  const pair = await twoInstallations(t);
  await fillBoth(pair);
  await pair.b.stop();
  assert.deepEqual(await untouched([pair.a, pair.b], () => clash(pair)), []);
});
