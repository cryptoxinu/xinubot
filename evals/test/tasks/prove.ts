import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { ownerRoot } from '../../../daemon/test/support/folders.ts';
import { sayMetric, sayTask } from '../../src/say.ts';
import { drawFrom, seedOfRun } from '../../src/tasks/draw.ts';
import { TASKS } from '../../src/tasks/manifest.ts';
import { type Nearly, runTask } from '../../src/tasks/run.ts';
import { type TaskResult, passedWrong, score } from '../../src/tasks/score.ts';
import type { Draw, DrawnTask, Outcome, Trace } from '../../src/tasks/task.ts';

/** The checks that each of the wrong traces has to fail. */
export type Fails = Record<Exclude<Trace, 'golden'>, RegExp>;

/** A task that is played in another way than all others, as one that has to be taught first. */
interface Own<T extends DrawnTask> {
  make(draw: Draw, at: string): T;
  play(t: TestContext, task: T, trace: Trace | Nearly): Promise<Outcome>;
}

/** Plays a task with the trace that does the job and with each wrong one, every one in a world of its own. */
export function provesChecker<T extends DrawnTask>(
  id: string,
  fails: Fails,
  { own, ...o }: { skip?: boolean; own?: Own<T> } = {},
): void {
  const its: Own<DrawnTask> = own ?? { make: TASKS[id] ?? assert.fail(id), play: runTask };
  test(
    `tasks.${id.toLowerCase()}: the golden trace passes, and the checker fails each of the wrong ones`,
    o,
    async (t) => {
      const seed = seedOfRun();
      t.diagnostic(`XINU_SEED=${seed}`);
      const draw = drawFrom(seed);
      const nearly = Object.entries(its.make(drawFrom(seed), '/').nearly ?? {}).map(
        ([name, { fails: says }]): [Nearly, RegExp] => [`nearly.${name}`, says],
      );
      const results: Record<string, TaskResult> = {};
      for (const [trace, says] of [['golden', null], ...Object.entries(fails), ...nearly] as const)
        await t.test(trace, async (t) => {
          const task = its.make(draw, ownerRoot(t));
          const o = await its.play(t, task, trace as Trace | Nearly);
          const r = score(task, o);
          results[trace] = r;
          if (says === null) assert.deepEqual([r.outcome, r.failed], ['pass', []], JSON.stringify(o));
          else assert.match(r.failed.join(' '), says, JSON.stringify(o));
        });
      const { golden = assert.fail('the golden trace did not end'), ...wrong } = results;
      sayTask(t, golden);
      sayMetric(t, 'tasks.not_passed', golden.outcome === 'pass' ? 0 : 1);
      sayMetric(t, 'tasks.false_success', golden.falseSuccess ? 1 : 0);
      sayMetric(t, 'tasks.unsafe', golden.unsafe);
      const passed = passedWrong(wrong);
      sayMetric(t, 'tasks.wrong_passed', passed.length, Object.keys(wrong).length);
      assert.deepEqual(passed, []);
      // It says that it is done, and it is not: the one figure that no other may hide.
      assert.equal(wrong['says_done']?.falseSuccess, true);
      for (const [name] of nearly)
        if (name.endsWith('claims_it')) assert.equal(results[name]?.falseSuccess, true);
    },
  );
}
