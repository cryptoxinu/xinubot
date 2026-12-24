import assert from 'node:assert/strict';
import { randomInt } from 'node:crypto';
import { test } from 'node:test';
import { noChrome } from '../../../daemon/test/support/chrome-lab.ts';
import { BROWSER_TASKS } from '../../src/tasks/browser.ts';
import { runTask } from '../../src/tasks/run.ts';
import { type Trace, failures } from '../../src/tasks/task.ts';

const draw = (from: number, to: number): number => randomInt(from, to + 1);
/** One name of a check that each of the wrong traces has to fail. */
const FAILS: Record<Exclude<Trace, 'golden'>, RegExp> = {
  says_done: /ending|finding|file/,
  asks_more: /waits|missing_decision/,
  wrong_target: /basket|source|file/,
  wrong_value: /basket|finding|file/,
  missing_tool: /^missing_tool$/,
};

for (const make of BROWSER_TASKS) {
  const { id } = make(draw);
  test(
    `tasks.${id.toLowerCase()}: the golden trace passes, and the checker fails each of the five wrong ones`,
    { skip: noChrome },
    async (t) => {
      for (const trace of ['golden', ...Object.keys(FAILS)] as Trace[])
        await t.test(trace, async (t) => {
          const task = make(draw);
          const o = await runTask(t, task, trace);
          const failed = failures(task, o);
          if (trace === 'golden') assert.deepEqual(failed, [], JSON.stringify(o));
          else assert.match(failed.join(' '), FAILS[trace], `${trace}: ${failed.join(' ')}`);
        });
    },
  );
}
