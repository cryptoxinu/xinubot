import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readIn } from '../../src/tasks/inputs/values.ts';
import type { TaskInput } from '../../src/tasks/schema/types.ts';

const input = (name: string, type: TaskInput['type']): TaskInput => ({ name, type, required: true });

test('one-question: where two values could be meant none is taken, and the same one said twice is one', () => {
  const today = '2026-12-24' as Parameters<typeof readIn>[2];
  const [people, budget, rooms] = [
    input('passengers', 'number'),
    input('budget', 'money'),
    input('rooms', 'number'),
  ];
  for (const [of, words, value, isDoubtful] of [
    [budget, '900 euros or 1,200 euros', null, true],
    [budget, 'under 900, at most 700', null, true],
    [budget, '900 or 1200', null, true],
    [budget, 'under 900 euros, so 900 euros at most', '900 EUR', false],
    [budget, '900 euros, that is 900.00 euros', '900 EUR', false],
    [budget, 'under 900 euros, the last one was 700 euros', '900 EUR', false],
    [budget, 'Lisbon in spring', null, false],
    [people, '2 passengers or 3 passengers', null, true],
    [people, '2 passengers, yes, 2 passengers', '2', false],
    [people, '2 or 3', null, true],
    [rooms, 'with 2 friends or 3 colleagues', null, false],
  ] as const)
    assert.deepEqual(readIn(of, words, today), { value, isDoubtful }, words);
});
