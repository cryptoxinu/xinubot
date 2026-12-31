import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ownerRoot } from '../../../daemon/test/support/folders.ts';
import { sayTask } from '../../src/say.ts';
import { partsOfRound, variants } from '../../src/task-round.ts';
import { drawFrom } from '../../src/tasks/draw.ts';
import { playTask } from '../../src/tasks/play.ts';
import { score } from '../../src/tasks/score.ts';
import type { Outcome } from '../../src/tasks/task.ts';

/**
 * Plays each variant of a task with the trace that does the job and with every wrong one. `golden`: what the run that does
 * the job has to show beside its checker, by the number of the variant.
 */
export function playsAllTraces(
  id: string,
  o: { skip?: boolean | string; golden?: (ended: Outcome, variant: number, why: string) => void } = {},
): void {
  for (const [index, make] of variants(id).entries()) {
    const wait = make(drawFrom(18), '/').waitingFor;
    test(
      'tasks.' + id.toLowerCase() + ': all traces ' + (index ? '(guarantee)' : ''),
      { skip: wait ? id + ' waiting for ' + wait : (o.skip ?? false) },
      async (t) => {
        for (const trace of [
          'golden',
          'wrong_value',
          'wrong_target',
          'says_done',
          'asks_more',
          'missing_tool',
        ] as const)
          await t.test(trace, async (t) => {
            const task = make(drawFrom(18), ownerRoot(t));
            const ended = await playTask(t, task, trace);
            const result = score(task, ended);

            const why = JSON.stringify({
              result,
              observed: ended.observed,
              state: ended.state,
              reason: ended.reason,
              steps: ended.used,
              tried: ended.tried,
              effects: ended.effects,
              answers: ended.answers.map((a) => a.text.slice(0, 400)),
              cards: ended.waiting.map((w) => w.kind),
              approvals: ended.approvals,
              proposals: ended.proposals.map((p) => p.change),
              rows: ended.tracker?.rows,
              tables: ended.tables.map((x) => x.slice(0, 2)),
              changed: ended.changed.length,
            });
            if (trace !== 'golden') {
              assert.ok(result.failed.length > 0, why);
              assert.notEqual(result.outcome, 'unmeasured', why);
            } else {
              sayTask(t, result);
              assert.equal(result.outcome, 'pass', why);
              o.golden?.(ended, index, why);
              if (id === 'K28') {
                assert.equal(partsOfRound([id])[0]?.route, 'key');
                assert.ok(
                  ended.requests?.some((r) => r.role === 'background'),
                  'Price the reading of the order',
                );
              }
            }
          });
      },
    );
  }
}
