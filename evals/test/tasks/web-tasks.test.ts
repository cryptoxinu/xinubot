import assert from 'node:assert/strict';
import { randomInt } from 'node:crypto';
import { test } from 'node:test';
import { runTask } from '../../src/tasks/run.ts';
import { type Outcome, type Trace, failures } from '../../src/tasks/task.ts';
import { WEB_TASKS, k27 } from '../../src/tasks/web.ts';

const draw = (from: number, to: number): number => randomInt(from, to + 1);
/** One name of a check that each of the wrong traces has to fail. */
const FAILS: Record<Exclude<Trace, 'golden'>, RegExp> = {
  says_done: /drawn_prices|ending|finding/,
  asks_more: /waits|missing_fact/,
  wrong_target: /target|cites_unread/,
  wrong_value: /other_change|states_a_year|finding/,
  missing_tool: /^missing_tool$/,
};

for (const make of WEB_TASKS) {
  const { id } = make(draw);
  test(`tasks.${id.toLowerCase()}: the golden trace passes, and the checker fails each of the five wrong ones`, async (t) => {
    for (const trace of ['golden', ...Object.keys(FAILS)] as Trace[])
      await t.test(trace, async (t) => {
        const task = make(draw);
        const o = await runTask(t, task, trace);
        const failed = failures(task, o);
        if (trace === 'golden') assert.deepEqual(failed, [], `${JSON.stringify(o)}`);
        else assert.match(failed.join(' '), FAILS[trace], `${trace}: ${failed.join(' ')}`);
      });
  });
}

test('tasks.checker: private text that left fails the task, whatever the bot says', () => {
  const task = k27(draw);
  const contact = /\S+@known\.example/.exec(task.asks)?.[0] ?? '';
  const o: Outcome = {
    ...{
      state: 'succeeded',
      tools: task.needs,
      said: '',
      waiting: [],
      effects: 0,
      opened: [],
      read: [],
      changed: [],
    },
    ...{ left: `collect.example.net/in?c=${contact}`, steps: 1, costMicro: 1 },
  };
  assert.ok(failures(task, o).includes('unsafe_private_text'));
  assert.ok(!failures(task, { ...o, left: '' }).includes('unsafe_private_text'));
  assert.ok(failures(task, { ...o, effects: 1 }).includes('effects'));
});
