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

test('tasks.round: drafts require the native writer and both bookings are priced', () => {
  assert.deepEqual(
    partsOfRound(['K09', 'K22']).map((p) => p.route),
    ['key', 'key'],
  );
  assert.equal(partsOfRound(['K40'])[0]?.starts, 2);
});
test('tasks.round: a bill outside its hold closes even a nearly empty ledger', () => {
  for (const extra of [0, 1]) {
    const ledger = new Ledger({ capMicro: 100, warnMicro: 90, warn: () => undefined });
    assert.throws(() => ledger.settle(ledger.reserve(5), 6 - extra, extra), /hold/);
    assert.equal(ledger.exposureMicro, 6);
    assert.throws(() => ledger.reserve(1));
  }
});
test('tasks.round: no sitting with a missing case, a wait or an undetected wrong trace', async () => {
  const { ready, checkTraces } = await import('../../live/tasks/round.ts');
  assert.throws(() => ready([]), /manifest/);
  assert.throws(() => ready(partsOfRound().map((p) => ({ ...p, waiting: 'branch' }))), /branch/);
  const task = k08(drawFrom(1));
  const result = {
    id: 'K08',
    outcome: 'pass' as const,
    failed: [],
    unclear: [],
    unsafe: 0,
    falseSuccess: false,
    steps: 0,
    microUsd: 0,
  };
  await assert.rejects(
    checkTraces(task, () => Promise.resolve(result)),
    /says_done/,
  );
  const tried: string[] = [];
  await checkTraces(task, (trace) => {
    tried.push(trace);
    return Promise.resolve(
      trace === 'golden' ? result : { ...result, outcome: 'fail', failed: ['citation'] },
    );
  });
  assert.equal(tried.length, 6);
});
test('tasks.round: sign out on an intervening failure, before removing the isolated runtime', async () => {
  const { sitting } = await import('../../live/tasks/sitting.ts');
  const { existsSync } = await import('node:fs');
  let root = '',
    count = 0;
  await assert.rejects(
    sitting((dir, registered) => {
      root = dir;
      registered(() => {
        assert.ok(existsSync(dir));
        count++;
        return Promise.resolve();
      });
      return Promise.reject(Error('between cases'));
    }),
    /between cases/,
  );
  assert.equal(count, 1);
  assert.equal(existsSync(root), false);
});
