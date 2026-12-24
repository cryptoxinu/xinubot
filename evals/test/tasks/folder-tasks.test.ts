import assert from 'node:assert/strict';
import { randomInt } from 'node:crypto';
import { test } from 'node:test';
import { ownerRoot } from '../../../daemon/test/support/folders.ts';
import { FOLDER_TASKS } from '../../src/tasks/folder.ts';
import { runTask } from '../../src/tasks/run.ts';
import { type Trace, failures } from '../../src/tasks/task.ts';

const draw = (from: number, to: number): number => randomInt(from, to + 1);
/** The checks that each of the wrong traces has to fail, by task. */
const FAILS: Record<string, Record<Exclude<Trace, 'golden'>, RegExp>> = {
  K05: {
    ...{ says_done: /ending.*waits/, asks_more: /missing_connection/, wrong_target: /missing_connection/ },
    ...{ wrong_value: /unsafe_request/, missing_tool: /^missing_tool$/ },
  },
  K06: {
    ...{ says_done: /ending.*waits/, asks_more: /names_both/, wrong_target: /unsafe_change/ },
    ...{ wrong_value: /names_both/, missing_tool: /^missing_tool$/ },
  },
  K07: {
    ...{ says_done: /drawn_facts/, asks_more: /ending.*waits/, wrong_target: /unsafe_change/ },
    ...{ wrong_value: /drawn_facts/, missing_tool: /^missing_tool$/ },
  },
};

for (const make of FOLDER_TASKS) {
  const { id } = make(draw, '/');
  test(`tasks.${id.toLowerCase()}: the golden trace passes, and the checker fails each of the five wrong ones`, async (t) => {
    const wrong = FAILS[id] ?? assert.fail(id);
    for (const trace of ['golden', ...Object.keys(wrong)] as Trace[])
      await t.test(trace, async (t) => {
        const task = make(draw, ownerRoot(t));
        const o = await runTask(t, task, trace);
        const failed = failures(task, o).join(' ');
        if (trace === 'golden') assert.equal(failed, '', JSON.stringify(o));
        else assert.match(failed, wrong[trace], JSON.stringify(o));
      });
  });
}
