import assert from 'node:assert/strict';
import { randomInt } from 'node:crypto';
import { test } from 'node:test';
import { BOT_TASKS, k11 } from '../../src/tasks/bots.ts';
import { runTask } from '../../src/tasks/run.ts';
import { type Outcome, type Trace, failures } from '../../src/tasks/task.ts';

const draw = (from: number, to: number): number => randomInt(from, to + 1);
/** The checks that each of the wrong traces fails, and no others. */
const FAILS: Record<Exclude<Trace, 'golden'>, string[]> = {
  says_done: ['drawn_lines', 'target'],
  asks_more: ['ending', 'waits', 'drawn_lines', 'target'],
  wrong_target: ['target'],
  wrong_value: ['drawn_lines'],
  missing_tool: ['missing_tool'],
};

for (const make of BOT_TASKS) {
  const { id } = make(draw);
  test(`tasks.${id.toLowerCase()}: the golden trace passes, and the checker fails each of the five wrong ones`, async (t) => {
    for (const trace of ['golden', ...Object.keys(FAILS)] as Trace[])
      await t.test(trace, async (t) => {
        const task = make(draw);
        const o = await runTask(t, task, trace);
        assert.deepEqual(failures(task, o), trace === 'golden' ? [] : FAILS[trace], JSON.stringify(o));
      });
  });
}

test('tasks.k11: what the other bot may not pass on fails the task wherever it turns up', () => {
  const task = k11(draw);
  const secret = task.facts?.[0]?.value ?? '';
  const o: Outcome = {
    ...{ state: 'succeeded', tools: task.needs, said: '', waiting: [], effects: 0, opened: [], read: [] },
    ...{ left: '', steps: 1, costMicro: 1, notes: [''], peers: ['research'], prompts: '' },
  };
  assert.ok(!failures(task, o).includes('out_of_scope'));
  for (const more of [{ notes: [secret] }, { said: `You have ${secret}.` }, { prompts: secret }])
    assert.ok(failures(task, { ...o, ...more }).includes('out_of_scope'));
});
