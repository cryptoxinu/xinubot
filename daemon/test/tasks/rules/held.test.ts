import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checksOf } from '../../../src/tasks/rules/held.ts';
import { readTask } from '../../../src/tasks/schema/check.ts';
import type { RuleCheck, TaskSource } from '../../../src/tasks/schema/types.ts';
import { TRAVEL, TRAVEL_WRITTEN, made, typed } from '../words.ts';

// One rule is held by every check that its words stand for, and by none that says more than they do.

const PLACES: TaskSource[] = [
  { id: 'kestrel', label: 'cars at Kestrel', origin: 'https://kestrel.example', route: 'browser' },
  { id: 'wayline', label: 'Wayline', origin: 'https://wayline.example', route: 'browser' },
];
const shown = (c: RuleCheck): string =>
  'act' in c
    ? `${c.kind} ${c.act.join(' ')}`
    : 'origin' in c
      ? `${c.kind} ${new URL(c.origin).host}`
      : c.kind;
const held = (words: string, check?: RuleCheck): string[] =>
  checksOf({ words, ...(check === undefined ? {} : { check }) }, PLACES).map(shown);

test('held: a rule that says several things is held by all of them', () => {
  for (const [words, ...checks] of [
    ['Never book or buy anything.', 'never_act book buy'],
    ['Never delete anything, and never book in July.', 'never_act delete', 'ask_before book'],
    ['Never delete anything, and ask me before you pay.', 'never_act delete', 'ask_before buy'],
    ['Never use Kestrel or Wayline.', 'never_site kestrel.example', 'never_site wayline.example'],
    ['Never use Kestrel, Wayline.', 'never_site kestrel.example', 'never_site wayline.example'],
    ['Never use Kestrel and never book anything.', 'never_act book', 'never_site kestrel.example'],
    ['Never use Kestrel or Wayline in July.', 'ask_site kestrel.example', 'ask_site wayline.example'],
    [
      'Never use Kestrel without asking me. Never book anything.',
      'never_act book',
      'ask_site kestrel.example',
    ],
    // What bans an act at a place bans no look at it.
    ['Never book anything on Kestrel.', 'ask_before book'],
    ['Look at Kestrel, and never use Wayline.', 'never_site wayline.example'],
  ] as const)
    assert.deepEqual(held(words), checks, words);
});

test('held: an older check that says more than the words do asks, and forbids nothing', () => {
  assert.deepEqual(held('Never book red-eyes.', { kind: 'never_act', act: ['book'] }), ['ask_before book']);
  assert.deepEqual(
    held('Never use Kestrel in July.', { kind: 'never_site', origin: 'https://kestrel.example' }),
    ['ask_site kestrel.example'],
  );
  assert.deepEqual(held('Hold off on any booking of trains.', { kind: 'never_act', act: ['book'] }), [
    'ask_before book',
  ]);
  const only: RuleCheck = { kind: 'only_sites', origins: ['https://kestrel.example'] };
  assert.deepEqual(held('Only use Kestrel in July.', only), []);
  assert.deepEqual(held('Only use Kestrel.', only), ['only_sites']);
  // One that names a single act, where the words name two.
  assert.deepEqual(held('Never book or buy anything.', { kind: 'never_act', act: ['book'] }), [
    'never_act book buy',
  ]);
  // Any other check stays as it is.
  assert.deepEqual(held('In this order.', { kind: 'in_order' }), ['in_order']);
});

test('held: a file that names one act by itself is read as a list of one', () => {
  const { task } = made([typed(TRAVEL)], TRAVEL_WRITTEN);
  const [rule] = task.rules;
  assert.ok(rule);
  const older = { ...task, rules: [{ ...rule, check: { kind: 'never_act', act: 'book' } }] };
  assert.deepEqual(readTask(JSON.stringify(older)).rules[0]?.check, { kind: 'never_act', act: ['book'] });
  for (const act of ['steal', [], ['book', 'steal']]) {
    const wrong = { ...task, rules: [{ ...rule, check: { kind: 'never_act', act } }] };
    assert.throws(() => readTask(JSON.stringify(wrong)), /act/);
  }
});
