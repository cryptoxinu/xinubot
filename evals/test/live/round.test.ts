import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rememberAccount } from '../../../daemon/src/runtime/claude-plan/billing.ts';
import { ownerRoot } from '../../../daemon/test/support/folders.ts';
import { PlanProbe, answers } from '../../../daemon/test/support/plan-daemon.ts';
import { attended } from '../../live/tasks/plan.ts';
import { drawFrom } from '../../src/tasks/draw.ts';
import { k08 } from '../../src/tasks/owner.ts';
import { runTask } from '../../src/tasks/run.ts';
import { score } from '../../src/tasks/score.ts';
import { Ledger } from '../../live/models/ledger.ts';
import { estimate, pricedJobs, tasksLoad } from '../../src/live.ts';
import { MANIFEST } from '../../src/tasks/manifest.ts';
import { beforeJob, partsOfRound, split, ROUND } from '../../src/task-round.ts';

test('tasks.round: the whole manifest and every paid subset fit with a fifth held back', () => {
  const all = partsOfRound();
  assert.deepEqual(
    all.map((p) => p.id),
    MANIFEST.map((r) => r.id),
  );
  assert.equal(new Set(all.map((p) => p.id)).size, 59);
  for (const parts of [all, all.filter((p) => p.route === 'key')]) {
    const jobs = pricedJobs(parts);
    assert.deepEqual(
      jobs.flatMap((j) => j.ids),
      parts.map((p) => p.id),
    );
    let spent = 0;
    for (const job of jobs) {
      const cap = beforeJob(job, spent);
      assert.ok(cap <= 5_000_000 && job.estimateMicro * 5 <= cap * 4);
      spent += cap;
    }
    assert.ok(spent <= ROUND);
  }
  assert.throws(() => partsOfRound(['K60']), /No estimate/);
  assert.throws(() => split(['K60'], new Map(), 0), /No estimate/);
  assert.throws(() => split(['X', 'X'], new Map([['X', 1]]), 0));
  assert.throws(() => split(['X'], new Map([['X', 4_000_000]]), 1));
});
test('tasks.round: actual settlements, unanswered requests and uncertain refusals count before starting a job', () => {
  const jobs = split(
    ['A', 'B', 'C'],
    new Map([
      ['A', 3_000_000],
      ['B', 2_500_000],
      ['C', 2_500_000],
    ]),
    0,
  );
  const last = jobs[2] ?? assert.fail();
  const ledger = new Ledger({ capMicro: 5_000_000, warnMicro: 4_000_000, warn: () => undefined });
  ledger.settle(ledger.reserve(3_000_000), 1_000_000, 125_000);
  ledger.reserve(750_000);
  assert.equal(ledger.exposureMicro, 1_875_000);
  assert.equal(beforeJob(last, 5_000_000 + ledger.exposureMicro), 3_125_000);
  assert.throws(() => beforeJob(last, 5_000_001 + ledger.exposureMicro), /did not start/);
  assert.throws(() => beforeJob(last, NaN));
});

test('tasks.round: an owner turn goes to the plan alone and its untrue claim still fails', async (t) => {
  const model = estimate(tasksLoad())[0]?.model ?? assert.fail();
  const probe = new PlanProbe([answers('Done.')]);
  const plan = attended({
    model,
    loginRoot: ownerRoot(t),
    transport: probe,
    confirm(_door, account, d) {
      d.store.tx((tx) =>
        rememberAccount(tx, account, { email: 'owner@example.test', organization: 'Acme' }, 0),
      );
      return Promise.resolve();
    },
  });
  const task = k08(drawFrom(1));
  assert.equal(partsOfRound([task.id])[0]?.route, 'plan');
  const outcome = await runTask(t, task, 'golden', undefined, plan);
  assert.equal(probe.sessions.length, 1);
  assert.equal(outcome.state, 'succeeded');
  assert.equal(outcome.costMicro, 0);
  assert.ok(outcome.tools.includes('memory'));
  assert.notEqual(score(task, outcome).outcome, 'pass');
});
