import assert from 'node:assert/strict';
import { test } from 'node:test';
import { unanswered } from '../../src/voices/unanswered.ts';

test('voices.unanswered: what the others wrote since the owner last did, and all of it when they never did', () => {
  const own = (m: string): boolean => m.startsWith('own');
  assert.deepEqual(unanswered(['a', 'own 1', 'b', 'c'], own), ['b', 'c']);
  assert.deepEqual(unanswered(['a', 'b'], own), ['a', 'b']);
  assert.deepEqual(unanswered(['a', 'own 1'], own), []);
  assert.deepEqual(unanswered([], own), []);
});
