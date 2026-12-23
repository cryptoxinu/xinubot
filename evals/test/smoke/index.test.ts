import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SUITES } from '../../src/index.ts';

test('evals.smoke: suite names are unique', () => {
  assert.equal(new Set(SUITES).size, SUITES.length);
});
