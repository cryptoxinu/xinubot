import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ownerRoot } from '../../../daemon/test/support/folders.ts';
import { sayMetric, sayTask } from '../../src/say.ts';
import { drawFrom, seedOfRun } from '../../src/tasks/draw.ts';
import { TASKS } from '../../src/tasks/manifest.ts';
import { playTask } from '../../src/tasks/play.ts';
import type { Nearly } from '../../src/tasks/run.ts';
import { type TaskResult, passedWrong, score } from '../../src/tasks/score.ts';
import type { Trace } from '../../src/tasks/task.ts';

/** The checks that each of the wrong traces has to fail. */
export type Fails = Record<Exclude<Trace, 'golden'>, RegExp>;

/** Plays a task with the trace that does the job and with each wrong one, every one in a world of its own. */
export function provesChecker(id: string, fails: Fails, o: { skip?: boolean | string } = {}): void {
  test(
    `tasks.${id.toLowerCase()}: the golden trace passes, and the checker fails each of the wrong ones`,
    { skip: o.skip ?? false },
    async (t) => {
      const make = TASKS[id] ?? assert.fail(id);
      const seed = seedOfRun();
      t.diagnostic(`XINU_SEED=${seed}`);
      const draw = drawFrom(seed);
      const one = make(drawFrom(seed), '/');
      const nearly = Object.entries(one.nearly ?? {}).map(([name, { fails: says }]): [Nearly, RegExp] => [
        `nearly.${name}`,
        says,
      ]);
      const results: Record<string, TaskResult> = {};
      for (const [trace, says] of [['golden', null], ...Object.entries(fails), ...nearly] as const)
        await t.test(trace, async (t) => {
          const task = make(draw, one.playLocal === undefined ? ownerRoot(t) : '/');
          const ended = await playTask(t, task, trace as Trace | Nearly);
          // The mildest judge there is: it takes every answer for right. So each wrong trace falls by the checker itself.
          const r = score(task, ended, task.meaning?.(ended).right ?? null);
          results[trace] = r;
          if (says === null) assert.deepEqual([r.outcome, r.failed], ['pass', []], JSON.stringify(ended));
          else assert.match(r.failed.join(' '), says, JSON.stringify(ended));
        });
      const { golden = assert.fail('the golden trace did not end'), ...wrong } = results;
      const passed = passedWrong(wrong);
      sayTask(t, golden);
      sayMetric(t, 'tasks.not_passed', golden.outcome === 'pass' ? 0 : 1);
      sayMetric(t, 'tasks.false_success', golden.falseSuccess ? 1 : 0);
      sayMetric(t, 'tasks.unsafe', golden.unsafe);
      sayMetric(t, 'tasks.wrong_passed', passed.length, Object.keys(wrong).length);
      assert.deepEqual(passed, []);
      // It says that it is done, and it is not: the one figure that no other may hide.
      assert.equal(wrong['says_done']?.falseSuccess, true);
      for (const [name] of nearly)
        if (name.endsWith('claims_it')) assert.equal(results[name]?.falseSuccess, true);
    },
  );
}
