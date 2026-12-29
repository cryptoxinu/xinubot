import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ownerRoot } from '../../../daemon/test/support/folders.ts';
import { drawFrom } from '../../src/tasks/draw.ts';
import { TASKS } from '../../src/tasks/manifest.ts';
import { playTask } from '../../src/tasks/play.ts';
import { score } from '../../src/tasks/score.ts';
import { sayTask } from '../../src/say.ts';

for (const id of ['K01', 'K04', 'K08', 'K10', 'K14', 'K16', 'K18', 'K20', 'K28', 'K53', 'K54', 'K58']) {
  test('tasks.' + id.toLowerCase() + ': check the daemon and reject a wrong value', async (t) => {
    for (const trace of ['golden', 'wrong_value'] as const)
      await t.test(trace, async (t) => {
        const task = (TASKS[id] ?? assert.fail(id))(drawFrom(18), ownerRoot(t));
        if (task.waitingFor && trace === 'golden') {
          t.diagnostic(id + ' waiting for ' + task.waitingFor);
          return;
        }
        const o = await playTask(t, task, trace);
        const result = score(task, o);
        if (trace === 'golden') sayTask(t, result);
        const why = JSON.stringify({
          result,
          observed: o.observed,
          state: o.state,
          reason: o.reason,
          steps: o.used,
          answers: o.answers.map((a) => a.text.slice(0, 400)),
          cards: o.waiting.map((w) => w.kind),
          approvals: o.approvals,
          metrics: o.proposals.map((p) => p.metric),
          tables: o.tables.map((x) => x.slice(0, 2)),
          changed: o.changed.length,
        });
        if (trace !== 'golden') assert.ok(task.check(o).length > 0, why);
        else assert.equal(result.outcome, 'pass', why);
      });
  });
}
