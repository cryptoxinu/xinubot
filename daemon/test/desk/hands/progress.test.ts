import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Progress } from '../../../src/desk/stuck.ts';

test('hands.stuck: a step that changes nothing twice is not tried a third time, and another way is asked for', () => {
  const p = new Progress();
  assert.deepEqual([p.before('press Save'), p.after('press Save', false)], ['go', 'go']);
  assert.deepEqual([p.before('press Save'), p.after('press Save', false)], ['go', 'other_way']);
  assert.equal(p.before('press Save'), 'refuse');
  assert.equal(p.before('press the keys cmd+s'), 'go', 'another way is free');
  assert.equal(p.after('press the keys cmd+s', true), 'go');
  assert.equal(p.before('press Save'), 'go', 'the window is another one now');
});

test('hands.stuck: eight steps of any kind without a change ask for the hand of the owner', () => {
  const p = new Progress();
  const said = Array.from({ length: 8 }, (_, i) => p.after(`step ${i}`, false));
  assert.deepEqual([said.slice(0, 7).every((x) => x === 'go'), said[7]], [true, 'ask_owner']);
  p.fresh();
  assert.equal(p.after('step 9', false), 'go');
});
