import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { FEATURES, type Feature } from '../../../daemon/src/features/list.ts';
import { ROOT } from '../../src/lib.ts';
import { LIST, checkFeatures, featuresIn, overdue } from '../../src/released/features.ts';
import { scratchDir } from '../helpers.ts';

function listed(t: TestContext, ...parts: string[]): string {
  const root = scratchDir(t);
  mkdirSync(dirname(join(root, LIST)), { recursive: true });
  const body = parts.map((p, i) => `  part-${i}: {\n    name: 'A part',\n${p}\n  },\n`).join('');
  writeFileSync(
    join(root, LIST),
    parts.length === 0
      ? 'export const FEATURES = {} as const satisfies X;\n'
      : `export const FEATURES = {\n${body}} as const satisfies X;\n`,
  );
  return root;
}
const rules = (root: string): string[] => checkFeatures(root).map((f) => f.rule);

test('features.listed: the text of the list is read as the program reads it', (t) => {
  const real: [string, Feature][] = Object.entries(FEATURES);
  assert.deepEqual(
    featuresIn(ROOT),
    real.map(([id, { since, until, moved, why }]) => ({
      ...{ id, since, until },
      ...(moved === undefined ? {} : { moved }),
      ...(why === undefined ? {} : { why }),
    })),
  );
  assert.deepEqual(checkFeatures(ROOT), []);
  assert.deepEqual(featuresIn(listed(t)), []);
});

test('features.ends: a switch goes in time, and its day is moved only with a reason', (t) => {
  const since = "    since: '2027-01-01',";
  assert.deepEqual(rules(listed(t, `${since}\n    until: '2027-06-30',`)), []);
  assert.deepEqual(rules(listed(t, `${since}\n    until: '2027-07-01',`)), ['feature-too-long']);
  assert.deepEqual(rules(listed(t, since)), ['feature-without-a-day']);
  const moved = `${since}\n    until: '2027-10-01',\n    moved: '2027-06-01',`;
  assert.deepEqual(rules(listed(t, moved)), ['feature-moved']);
  assert.deepEqual(rules(listed(t, `${moved}\n    why: "It isn't used enough yet",`)), []);

  const root = listed(t, `${since}\n    until: '2027-06-30',`);
  assert.deepEqual(overdue(root, '2027-06-30'), []);
  assert.match(overdue(root, '2027-07-01').join(), /"part-0" was to go by 2027-06-30/);
});
