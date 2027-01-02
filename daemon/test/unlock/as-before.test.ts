import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { LOCK } from '../../src/unlock/open.ts';
import { asItWorks } from '../support/as-before.ts';
import '../support/no-lock.ts';

test('unlock.as_before: with the switch off every order is judged and kept as before there was a lock', async (t) => {
  assert.equal(LOCK.open, false, '`no-lock.ts` has switched it off');
  const before = JSON.parse(readFileSync(join(import.meta.dirname, 'as-before.json'), 'utf8')) as unknown;
  assert.deepEqual(await asItWorks(t), before);
});
