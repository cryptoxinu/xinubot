import assert from 'node:assert/strict';
import { randomInt } from 'node:crypto';
import { type TestContext, test } from 'node:test';
import { type TaughtTask, runTaught } from '../../src/tasks/taught.ts';
import { type Trace, failures } from '../../src/tasks/task.ts';

export const draw = (from: number, to: number): number => randomInt(from, to + 1);

/** The golden trace passes, and each of the five wrong ones fails the check that is named for it. */
export function sixTraces(
  make: (d: typeof draw) => TaughtTask,
  fails: Record<Exclude<Trace, 'golden'>, RegExp>,
): void {
  const { id } = make(draw);
  test(`tasks.${id.toLowerCase()}: the golden trace passes, and the checker fails each of the five wrong ones`, async (t) => {
    for (const trace of ['golden', ...Object.keys(fails)] as Trace[])
      await t.test(trace, async (t: TestContext) => {
        const task = make(draw);
        const o = await runTaught(t, task, trace);
        const failed = failures(task, o);
        if (trace === 'golden') assert.deepEqual(failed, [], JSON.stringify(o));
        else assert.match(failed.join(' '), fails[trace], `${trace}: ${failed.join(' ')}`);
      });
  });
}
