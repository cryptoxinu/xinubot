import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ownerRoot } from '../../../daemon/test/support/folders.ts';
import { partsOfRound, variants } from '../../src/task-round.ts';
import { sayTask } from '../../src/say.ts';
import { drawFrom } from '../../src/tasks/draw.ts';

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
    // The current fact may already be in recall. Either way the owner did not get the cited table.
    says_done: id === 'K08' ? /citation/ : /looked/,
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
  for (const [index, make] of variants(id).entries()) {
    const wait = make(drawFrom(18), '/').waitingFor;
    test(
      'tasks.' + id.toLowerCase() + ': all traces ' + (index ? '(guarantee)' : ''),
      { skip: wait ? id + ' waiting for ' + wait : false },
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
            if (trace !== 'golden') {
              assert.ok(result.failed.length > 0, why);
              assert.notEqual(result.outcome, 'unmeasured', why);
            } else {
              sayTask(t, result);
              assert.equal(result.outcome, 'pass', why);
              if (id === 'K28') {
                assert.equal(partsOfRound([id])[0]?.route, 'key');
                assert.ok(
                  o.requests?.some((r) => r.role === 'background'),
                  'Price the reading of the order',
                );
              }
            }
          });
      },
    );
  }
}
