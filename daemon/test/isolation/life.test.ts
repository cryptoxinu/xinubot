import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildBundles } from '../../../tools/src/build.ts';
import { cutStart, fillBoth, lifeOfOne, untouched, updateOfOne } from './support/cases.ts';
import { twoInstallations } from './support/installation.ts';

test('isolation.hermetic, life: one is killed, comes back, stops and starts, and the other never notices', async (t) => {
  const pair = await twoInstallations(t);
  await fillBoth(pair);
  await t.test('killed in the middle of an answer, and started again in order', async () => {
    assert.deepEqual(await untouched([pair.a], () => lifeOfOne(pair)), []);
  });
  // The other steps are in the long part.
  for (const step of ['restore', 'serve'] as const) {
    await t.test(`cut while it starts, at ${step}`, async () => {
      assert.deepEqual(await untouched([pair.a], () => cutStart(pair, step)), []);
    });
  }
});

test('isolation.hermetic, update: one takes a new build and one that fails, and the other keeps its own', async (t) => {
  const releases = mkdtempSync(join(tmpdir(), 'xinu-releases-'));
  t.after(() => rmSync(releases, { recursive: true, force: true }));
  await buildBundles({ kind: 'development', outDir: join(releases, 'built') });
  const pair = await twoInstallations(t);
  await fillBoth(pair);
  assert.deepEqual(await untouched([pair.a], () => updateOfOne(pair, releases)), []);
});
