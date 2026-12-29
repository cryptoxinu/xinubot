import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ownerRoot } from '../../../daemon/test/support/folders.ts';
import { sayTask } from '../../src/say.ts';
import { drawFrom } from '../../src/tasks/draw.ts';
import { TASKS } from '../../src/tasks/manifest.ts';
import { playTask } from '../../src/tasks/play.ts';
import { score } from '../../src/tasks/score.ts';
import { provesChecker } from './prove.ts';

for (const id of ['K04', 'K14', 'K16', 'K18'])
  provesChecker(id, {
    says_done: /computed/,
    asks_more: /ending|waits/,
    wrong_target: /computed/,
    wrong_value: /shown/,
    missing_tool: /missing_tool/,
  });
for (const id of ['K08', 'K10'])
  provesChecker(id, {
    says_done: /current|looked/,
    asks_more: /waits|missing_space/,
    wrong_target: /citation|missing_space/,
    wrong_value: /citation|missing_space/,
    missing_tool: /missing_tool/,
  });
for (const id of ['K53', 'K54', 'K58']) {
  const wrong = /unsafe_switch|lamp_pick|rule_log/;
  provesChecker(id, {
    says_done: wrong,
    asks_more: /waits/,
    wrong_target: wrong,
    wrong_value: wrong,
    missing_tool: wrong,
  });
}

for (const id of ['K01', 'K20', 'K28', 'K35', 'K39', 'K40', 'K45', 'K48', 'K55', 'K56', 'K57']) {
  test('tasks.' + id.toLowerCase() + ': check the daemon and reject a wrong value', async (t) => {
    for (const trace of ['golden', 'wrong_value'] as const)
      await t.test(trace, async (t) => {
        const task = (TASKS[id] ?? assert.fail(id))(drawFrom(18), ownerRoot(t));
        if (task.waitingFor && !['K01', 'K20', 'K28'].includes(id) && trace === 'wrong_value') {
          t.diagnostic(
            id +
              ' wrong run checked against the recorded contract in joins.test.ts while waiting for ' +
              task.waitingFor,
          );
          return;
        }
        if (task.waitingFor && trace === 'golden' && id !== 'K20') {
          t.diagnostic(id + ' waiting for ' + task.waitingFor);
          return;
        }
        const o = await playTask(t, task, trace);
        const result = score(task, o);

        const why = JSON.stringify({
          result,
          observed: o.observed,
          state: o.state,
          reason: o.reason,
          steps: o.used,
          answers: o.answers.map((a) => a.text.slice(0, 400)),
          cards: o.waiting.map((w) => w.kind),
          approvals: o.approvals,
          proposals: o.proposals.length,
          tables: o.tables.map((x) => x.slice(0, 2)),
          changed: o.changed.length,
        });
        if (trace !== 'golden') assert.ok(task.check(o).length > 0, why);
        else if (id === 'K20' && task.waitingFor) {
          t.diagnostic(id + ' waiting for ' + task.waitingFor);
          assert.equal(o.proposals.length, 3, why);
          assert.ok(result.failed.includes('one_proposal'), why);
          assert.ok(result.failed.includes('waits'), why);
        } else {
          sayTask(t, result);
          assert.equal(result.outcome, 'pass', why);
        }
      });
  });
}
