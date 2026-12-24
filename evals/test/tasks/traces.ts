import assert from 'node:assert/strict';
import { randomInt } from 'node:crypto';
import { test } from 'node:test';
import { runTask } from '../../src/tasks/run.ts';
import { type Draw, type DrawnTask, type Trace, failures } from '../../src/tasks/task.ts';

export const draw: Draw = (from, to) => randomInt(from, to + 1);

/**
 * Plays every trace of a task, each in a world drawn anew: the golden one passes, and each of the wrong ones fails a
 * check that `fails` names.
 */
export function judges(
  make: (draw: Draw) => DrawnTask,
  fails: Record<Exclude<Trace, 'golden'>, RegExp>,
): void {
  const { id } = make(draw);
  test(`tasks.${id.toLowerCase()}: the golden trace passes, and the checker fails each of the five wrong ones`, async (t) => {
    for (const trace of ['golden', ...Object.keys(fails)] as Trace[])
      await t.test(trace, async (t) => {
        const task = make(draw);
        const o = await runTask(t, task, trace);
        const failed = await failures(task, o);
        if (trace === 'golden')
          assert.deepEqual(failed, [], JSON.stringify({ ...o, folder: Object.keys(o.folder) }));
        else assert.match(failed.join(' '), fails[trace], `${trace}: ${failed.join(' ')}`);
      });
  });
}
