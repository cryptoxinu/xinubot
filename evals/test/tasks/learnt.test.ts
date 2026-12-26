import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgainOutcome } from '../../src/tasks/again.ts';
import { drawFrom } from '../../src/tasks/draw.ts';
import { k46 } from '../../src/tasks/learnt.ts';
import { provesChecker } from './prove.ts';

const missing_tool = /^missing_tool$/;
provesChecker('K46', {
  ...{ says_done: /first_ledger ledger not_learnt/, asks_more: /ending waits/ },
  ...{ wrong_target: /^ledger$/, wrong_value: /^ledger$/, missing_tool },
});
provesChecker('K47', {
  ...{ says_done: /finding/, asks_more: /waits/, wrong_target: /finding|cites_unread/ },
  ...{ wrong_value: /finding/, missing_tool },
});

test('tasks.k46_first_time: the first of the two times is held to the steps and the dollars of the task as well', () => {
  const task = k46(drawFrom(1));
  const failed = (steps: number, costMicro: number): string[] => {
    const o = { first: { state: 'succeeded', steps, costMicro, made: [] }, made: [], learnt: 1, steps: 1 };
    return task
      .check(o as unknown as AgainOutcome)
      .filter((what) => what.startsWith('first_') && what !== 'first_ledger');
  };
  assert.deepEqual(failed(30, 50_000), []);
  assert.deepEqual(failed(31, 50_000), ['first_steps']);
  assert.deepEqual(failed(30, 50_001), ['first_cost']);
});
