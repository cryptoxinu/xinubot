import assert from 'node:assert/strict';
import { test } from 'node:test';
import { backUpBoth, clash, fillBoth, ledToDisk, untouched } from './support/cases.ts';
import { twoInstallations } from './support/installation.ts';

test('isolation.hermetic, clash: led to the disk, the data or the port of the other one, a daemon stops and touches nothing', async (t) => {
  const pair = await twoInstallations(t);
  await fillBoth(pair);
  assert.deepEqual(await backUpBoth(pair), []);
  assert.deepEqual(await untouched([pair.a], () => ledToDisk(pair)), []);
  await pair.b.stop();
  assert.deepEqual(await untouched([pair.a, pair.b], () => clash(pair)), []);
});
