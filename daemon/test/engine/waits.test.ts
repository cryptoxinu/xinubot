import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type InputEvent,
  LeaseLost,
  type RunOutcome,
  type RunPlan,
  setAutomationGate,
} from '../../src/engine/module.ts';
import { onSheetDue } from '../../src/engine/registry.ts';
import { PLAN_BUSY, beginPlanWait, beginShareWait } from '../../src/engine/plan-busy.ts';
import { refOf } from '../../src/tools/outcome.ts';
import {
  type EngineTest,
  allRuns,
  allowed,
  atWork,
  draftSend,
  engineStart,
  queueRun,
  rest,
} from '../support/engine-start.ts';
import { decision } from '../support/fake-gate.ts';
import { at } from '../support/race.ts';
import { CARD, DEVICE, NO_LABELS } from '../support/temp-store.ts';

const HOUR = 60 * 60_000;
const waitFor = (x: EngineTest, needs: string, ref: string, ms = HOUR): RunOutcome =>
  ({ state: 'needs_owner', needs, ref, until: x.clock.now() + ms }) as RunOutcome;

/** The next worker reads its inputs and ends; the answer fills when it does. */
function readNext(x: EngineTest): InputEvent[] {
  const read: InputEvent[] = [];
  x.worker.next.push((ctx) => {
    ctx.commit((t) => void read.push(...ctx.takeInputs(t)));
    return { state: 'succeeded' };
  });
  return read;
}
const resumedBy = (x: EngineTest): unknown[] => x.worker.seen.map((c) => c.resumed?.by ?? null);

test('lease.fencing', async (t) => {
  await t.test('the run went on under another generation', async (t) => {
    const x = await engineStart(t);
    x.limit('day', 10);
    x.limit('month', 100);
    const w = await atWork(x);
    const step = w.ctx.beginStep({ kind: 'model' });
    const held = w.ctx.budget.reserve({
      ...{ runId: w.run.id, stepId: step.id, attempt: 1, amountMicro: 5, priceVersion: 1 },
    });
    assert.ok(held.ok);
    const a = await allowed(x, w);
    x.tx((tx) => tx.prepare('UPDATE runs SET generation = generation + 1 WHERE id = ?').run([w.run.id]));
    const all = (): unknown =>
      x.store.readTx((r) =>
        ['runs', 'steps', 'usage', 'reservations', 'actions'].map((n) =>
          r.prepare(`SELECT * FROM ${n}`).all(),
        ),
      );
    const before = all();
    const usage = {
      ...{ provider: 'p', model: 'm', input: 1, cachedRead: 0, cacheWrite: 0, output: 1, units: {} },
      ...{ requestBytes: 1, costMicro: 1, estimated: false },
    };
    assert.throws(() => w.ctx.beginStep({ kind: 'model' }), LeaseLost);
    assert.throws(() => w.ctx.endStep(step.id, { status: 'done' }), LeaseLost);
    assert.throws(() => w.ctx.commit(() => undefined), LeaseLost);
    assert.throws(() => w.ctx.budget.settle(held.id, usage), LeaseLost);
    assert.throws(
      () =>
        w.ctx.budget.reserve({ runId: w.run.id, stepId: 's', attempt: 2, amountMicro: 1, priceVersion: 1 }),
      LeaseLost,
    );
    await assert.rejects(w.ctx.effects.propose(x.draft(w.ctx, { text: 'new' })), LeaseLost);
    await assert.rejects(x.send(w.ctx, a.id), LeaseLost);
    assert.equal((await w.end()).state, 'running');
    assert.deepEqual(all(), before);
    assert.deepEqual(x.service.done, []);
  });
  await t.test('a lease that is lost aborts its worker at the next renewal', async (t) => {
    const x = await engineStart(t);
    const w = await atWork(x);
    await x.clock.advance(30_000);
    assert.equal(w.ctx.signal.aborted, false);
    x.tx((tx) => tx.prepare('UPDATE runs SET generation = generation + 1 WHERE id = ?').run([w.run.id]));
    await x.clock.advance(10_000);
    assert.equal(w.ctx.signal.aborted, true);
  });
});

test('lease.plan', async (t) => {
  const plan: RunPlan = { mode: 'run_everything', model: 'big', lane: 'runtime', budgetMicro: 7 };
  const x = await engineStart(t, { wire: (h) => h.provide('planner', { plan: () => plan }) });
  const w = await atWork(x);
  const of = (id: string): unknown => {
    const { mode, model, lane, budgetMicro, generation } = x.run(id);
    return { mode, model, lane, budgetMicro, generation };
  };
  assert.deepEqual(of(w.run.id), { ...plan, generation: 1 });
  plan.mode = 'read_only';
  const strict = await atWork(x);
  plan.mode = 'run_everything';
  const child = await atWork(x, () =>
    queueRun(x, { thread: x.thread(), parent: strict.run.id, source: 'delegate' }),
  );
  assert.equal(x.run(child.run.id).mode, 'read_only');
  for (const r of [child, strict, w]) await r.end();
});

test('wait.paths', async (t) => {
  await t.test('a restart, then one resume for the answer', async (t) => {
    const x = await engineStart(t);
    const w = await atWork(x);
    await w.end(waitFor(x, 'question', CARD));
    const lease = (): unknown =>
      x.store.readTx((r) =>
        r.prepare('SELECT lease_owner, lease_until FROM runs WHERE id = ?').get([w.run.id]),
      );
    assert.deepEqual({ ...(lease() as object) }, { lease_owner: null, lease_until: null });
    const before = x.run(w.run.id);
    await x.crash();
    assert.deepEqual(x.run(w.run.id), before);
    assert.equal(x.worker.seen.length, 1);
    const read = readNext(x);
    x.say(w.run.threadId, 'At noon');
    await rest();
    assert.deepEqual(resumedBy(x), [null, 'owner_message']);
    assert.deepEqual(
      read.map((i) => i.kind),
      ['owner_message'],
    );
    assert.deepEqual([x.run(w.run.id).state, x.run(w.run.id).generation], ['succeeded', 2]);
    assert.equal(allRuns(x).length, 1);
  });
  await t.test('a card that is answered', async (t) => {
    const x = await engineStart(t);
    const w = await atWork(x);
    const card = x.tx((tx) =>
      tx.putCard({
        ...{
          kind: 'question',
          threadId: w.run.threadId,
          runId: w.run.id,
          createdBy: 'bot',
          labels: NO_LABELS,
        },
        body: { prompt: 'When?', allowFreeText: true },
      }),
    );
    await w.end(waitFor(x, 'question', card));
    x.tx((tx) => tx.updateCard(card, { state: 'resolved', resolvedBy: DEVICE }));
    await rest();
    assert.deepEqual(resumedBy(x), [null, 'answer']);
    assert.equal(x.run(w.run.id).state, 'succeeded');
  });
  for (const state of ['resolved', 'expired'] as const)
    await t.test(`the first of several cards that is ${state}, of whichever kind`, async (t) => {
      const x = await engineStart(t);
      const w = await atWork(x);
      const about = {
        threadId: w.run.threadId,
        runId: w.run.id,
        createdBy: 'engine',
        labels: NO_LABELS,
      } as const;
      const [signIn = '', check = ''] = x.tx((tx) => [
        tx.putCard({
          ...about,
          kind: 'sign_in',
          body: { accountId: `acc_${'1'.repeat(26)}`, reason: 'expired' },
        }),
        tx.putCard({
          ...{ ...about, kind: 'challenge' },
          body: { leaseId: `lse_${'1'.repeat(26)}`, site: 'rondo.example', reason: 'check', pinnedUntil: 9 },
        }),
      ]);
      const ref = refOf('stp_1', { needs: 'sign_in', cards: [signIn, check], expiresAt: 0 });
      await w.end(waitFor(x, 'sign_in', ref));
      await rest();
      assert.equal(x.run(w.run.id).state, 'needs_owner');
      x.tx((tx) => tx.updateCard(check, state === 'resolved' ? { state, resolvedBy: null } : { state }));
      await rest();
      assert.deepEqual(resumedBy(x), [null, 'answer']);
      assert.equal(x.run(w.run.id).state, 'succeeded');
    });
  for (const down of [false, true])
    await t.test(
      `a child that ends while its parent waits${down ? ' and the daemon is down' : ''}`,
      async (t) => {
        const x = await engineStart(t);
        const w = await atWork(x);
        const child = await atWork(x, () =>
          queueRun(x, { thread: x.thread(), parent: w.run.id, source: 'delegate' }),
        );
        await w.end(waitFor(x, 'child', child.run.id));
        assert.equal(x.run(w.run.id).state, 'needs_owner');
        const read = readNext(x);
        if (down) {
          // The child's end was written, and the process died before anybody saw it.
          x.e.queue.close();
          await child.end();
          assert.equal(x.run(w.run.id).state, 'needs_owner');
          await x.crash();
        } else await child.end();
        await rest();
        assert.deepEqual(read, [{ kind: 'child', runId: child.run.id, state: 'succeeded' }]);
        assert.equal(x.run(w.run.id).state, 'succeeded');
        assert.equal(x.worker.seen.length, 3);
      },
    );
  await t.test('cancelled without a lease; a later answer finds nothing', async (t) => {
    const x = await engineStart(t);
    const w = await atWork(x);
    const a = await w.ctx.effects.propose(x.draft(w.ctx, { decision: decision('ask') }));
    await w.end(waitFor(x, 'approval', a.stepId));
    x.e.cancel(w.run.id, 'owner');
    assert.deepEqual([x.run(w.run.id).state, x.state(a.id)], ['cancelled', 'superseded']);
    assert.throws(() => x.approve(a.id));
    await rest();
    assert.equal(x.worker.seen.length, 1);
  });
  await t.test('an unattended wait whose approval expires', async (t) => {
    const x = await engineStart(t);
    const w = await atWork(x, () => queueRun(x, { thread: x.thread(), source: 'webhook' }));
    const a = await w.ctx.effects.propose(
      x.draft(w.ctx, { decision: decision('ask'), expiresAt: x.clock.now() + HOUR }),
    );
    await w.end(waitFor(x, 'approval', a.stepId, 2 * HOUR));
    const read = readNext(x);
    await x.clock.advance(HOUR);
    await rest();
    assert.deepEqual(resumedBy(x), [null, 'expired']);
    assert.deepEqual(read, [{ kind: 'decision', actionId: a.id, result: 'expired' }]);
    assert.equal(x.service.done.length, 0);
  });
  await t.test('a sheet that has a later end, and the run behind it', async (t) => {
    const until = { at: 0 };
    const x = await engineStart(t, {
      wire: () => {
        onSheetDue('test', (_, a) => (a.state === 'proposed' ? until.at : null));
      },
    });
    const w = await atWork(x);
    const a = await w.ctx.effects.propose(
      x.draft(w.ctx, { decision: decision('ask'), expiresAt: x.clock.now() + HOUR }),
    );
    await w.end(waitFor(x, 'approval', a.stepId));
    const { digest } = a;
    until.at = x.clock.now() + 3 * HOUR;
    await x.clock.advance(HOUR);
    await rest();
    assert.deepEqual([x.run(w.run.id).state, x.state(a.id)], ['needs_owner', 'proposed']);
    x.worker.next.push(async (ctx) => {
      ctx.commit((tx) => void ctx.takeInputs(tx));
      await x.send(ctx, a.id);
      return { state: 'succeeded' };
    });
    // The same act, long after its first end.
    assert.equal(x.action(a.id).digest, digest);
    x.approve(a.id);
    await rest();
    assert.deepEqual([x.run(w.run.id).state, x.state(a.id)], ['succeeded', 'confirmed']);
  });
  await t.test('approved: its run sends it under its new generation', async (t) => {
    const x = await engineStart(t);
    const w = await atWork(x);
    const a = await w.ctx.effects.propose(x.draft(w.ctx, { decision: decision('ask') }));
    await w.end(waitFor(x, 'approval', a.stepId));
    x.worker.next.push(async (ctx) => {
      ctx.commit((tx) => void ctx.takeInputs(tx));
      await x.send(ctx, a.id);
      return { state: 'succeeded' };
    });
    x.approve(a.id);
    await rest();
    assert.deepEqual(resumedBy(x), [null, 'decision']);
    assert.deepEqual([x.state(a.id), x.service.done.length, x.run(w.run.id).generation], ['confirmed', 1, 2]);
  });
  await t.test('the time it waits does not count', async (t) => {
    const x = await engineStart(t);
    const w = await atWork(x);
    await w.end(waitFor(x, 'question', CARD, 5 * HOUR));
    await x.clock.advance(4 * HOUR);
    const again = await atWork(x, () => x.say(w.run.threadId, 'At noon'));
    await x.clock.advance(29 * 60_000);
    assert.equal(again.ctx.signal.aborted, false);
    await x.clock.advance(60_000);
    assert.equal(again.ctx.signal.aborted, true);
    await again.end();
    assert.deepEqual([x.run(w.run.id).state, x.run(w.run.id).stateReason], ['failed', 'timeout']);
  });
  await t.test('a worker that never reads what ended its wait', async (t) => {
    const x = await engineStart(t);
    x.worker.usual = () => waitFor(x, 'question', CARD);
    const run = x.say(x.thread(), 'Hello');
    await rest();
    assert.deepEqual([x.run(run).state, x.run(run).stateReason], ['failed', 'inputs_unread']);
    assert.ok(x.worker.seen.length <= 5);
  });
  await t.test('a worker that reads nothing new and waits for what is over', async (t) => {
    const x = await engineStart(t);
    let turns = 0;
    x.worker.usual = (ctx) => {
      ctx.commit((tx) => void ctx.takeInputs(tx));
      // No child is there, so the wait is over before it begins. Without an end this would hold up the whole daemon.
      return ++turns > 30 ? { state: 'succeeded' } : waitFor(x, 'child', 'run_1');
    };
    const run = x.say(x.thread(), 'Hello');
    await rest();
    assert.deepEqual([x.run(run).state, x.run(run).stateReason], ['failed', 'inputs_unread']);
    assert.ok(turns <= 5, String(turns));
  });
  await t.test('a worker that gets on between waits that are over', async (t) => {
    const x = await engineStart(t);
    let turns = 0;
    x.worker.usual = (ctx) => {
      ctx.beginStep({ kind: 'model' });
      return ++turns > 8 ? { state: 'succeeded' } : waitFor(x, 'child', 'run_1');
    };
    const run = x.say(x.thread(), 'Hello');
    await rest();
    assert.equal(x.run(run).state, 'succeeded');
  });
});

test('wait.draft_review', async (t) => {
  for (const state of ['sent', 'discarded', 'expired'] as const)
    for (const moment of ['while it waits', 'while the daemon is down'])
      await t.test(`${state} ${moment}`, async (t) => {
        const x = await engineStart(t);
        const w = await atWork(x);
        const { draftId } = await draftSend(x, w.ctx);
        await w.end(waitFor(x, 'draft_review', draftId));
        const read = readNext(x);
        const end = (): void =>
          x.tx((tx) => {
            tx.prepare('UPDATE drafts SET state = ? WHERE id = ?').run([state, draftId]);
            x.e.signals.reviewEnded(tx, { ref: draftId, state });
            tx.append({
              type: 'draft.changed',
              threadId: w.run.threadId,
              payload: { draftId, cardId: CARD, rev: 2, state, editedAt: 0 },
            });
          });
        if (moment === 'while it waits') end();
        else {
          x.e.queue.close();
          end();
          await x.crash();
        }
        await rest();
        assert.deepEqual(read, [{ kind: 'draft', ref: draftId, state }]);
        assert.deepEqual(resumedBy(x), [null, 'draft']);
        assert.equal(x.run(w.run.id).state, 'succeeded');
      });
  await t.test('left alone until the wait ends', async (t) => {
    const x = await engineStart(t);
    const w = await atWork(x);
    const { draftId, action } = await draftSend(x, w.ctx);
    await w.end(waitFor(x, 'draft_review', draftId));
    readNext(x);
    await x.clock.advance(HOUR);
    await rest();
    assert.deepEqual(resumedBy(x), [null, 'expired']);
    assert.equal(x.run(w.run.id).state, 'succeeded');
    // The draft stays with the owner, whose send goes without the run.
    await x.crash();
    assert.equal(x.state(action.id), 'expired');
  });
});

test('race.wait_answer', async (t) => {
  let ended: Promise<unknown> = Promise.resolve();
  type Answer = (x: EngineTest) => unknown;
  const cases: Record<
    string,
    (x: EngineTest, w: Awaited<ReturnType<typeof atWork>>) => Promise<[RunOutcome, Answer]>
  > = {
    async decision(x, w) {
      const a = await w.ctx.effects.propose(x.draft(w.ctx, { decision: decision('ask') }));
      return [waitFor(x, 'approval', a.stepId), () => x.approve(a.id)];
    },
    async draft(x, w) {
      const { draftId } = await draftSend(x, w.ctx);
      return [
        waitFor(x, 'draft_review', draftId),
        () => {
          x.tx((tx) => x.e.signals.reviewEnded(tx, { ref: draftId, state: 'discarded' }));
          x.e.queue.pulse();
        },
      ];
    },
    async child(x, w) {
      const child = await atWork(x, () =>
        queueRun(x, { thread: x.thread(), parent: w.run.id, source: 'delegate' }),
      );
      return [waitFor(x, 'child', child.run.id), () => (ended = child.end())];
    },
    owner_message: (x, w) =>
      Promise.resolve([waitFor(x, 'question', CARD), () => void x.say(w.run.threadId, 'At noon')]),
  };
  for (const [by, make] of Object.entries(cases))
    for (const point of ['before_wait_commit', 'after_wait_commit', 'long before'])
      await t.test(`${by} ${point}`, async (t) => {
        const x = await engineStart(t);
        const w = await atWork(x);
        const [outcome, answer] = await make(x, w);
        const workers = x.worker.seen.length;
        const read = readNext(x);
        if (point === 'long before') {
          answer(x);
          await rest();
        } else at(point, () => void answer(x));
        await w.end(outcome);
        await ended;
        await rest();
        assert.equal(x.run(w.run.id).state, 'succeeded');
        assert.equal(x.worker.seen.length, workers + 1, 'one resume');
        assert.equal(x.worker.seen.at(-1)?.resumed?.by, by);
        assert.deepEqual(
          read.map((i) => i.kind),
          [by],
        );
      });
});

test('race.hold_start', async (t) => {
  let hold: string | null = null;
  const x = await engineStart(t, { wire: () => setAutomationGate(() => hold) });
  const start = (): string => queueRun(x, { thread: x.thread(), automation: 'digest' });
  await t.test('held before the lease', async () => {
    at('before_lease_commit', () => (hold = 'paused'));
    const run = start();
    await rest();
    assert.deepEqual(
      [x.run(run).state, x.run(run).stateReason, x.run(run).spentMicro],
      ['cancelled', 'held', 0],
    );
    assert.equal(x.worker.seen.length, 0);
  });
  await t.test('held after the lease', async () => {
    hold = null;
    at('after_lease_commit', () => (hold = 'paused'));
    const run = start();
    await rest();
    assert.equal(x.run(run).state, 'succeeded');
  });
});

test('wait.expiry_between: a time that is over between two looks at the clock still ends the wait', async (t) => {
  const x = await engineStart(t);
  const w = await atWork(x);
  await w.end(waitFor(x, 'question', 'crd_none'));
  assert.equal(x.run(w.run.id).state, 'needs_owner');
  const resume = x.e.workers.resume.bind(x.e.workers);
  x.e.workers.resume = (...of) => {
    const goesOn = resume(...of);
    x.e.workers.resume = resume;
    x.clock.set(1);
    return goesOn;
  };
  // One pass a millisecond before the end, and that millisecond is over when it sets the next wake.
  x.clock.set(HOUR - 1);
  x.e.queue.pulse();
  await rest();
  await x.clock.advance(1);
  await rest();
  assert.deepEqual(resumedBy(x), [null, 'expired']);
  assert.equal(x.run(w.run.id).state, 'succeeded');
});

test('plan_busy.leg: a long run waits for its share, then resumes once on the plan lane', async (t) => {
  const plan: RunPlan = { mode: 'ask', model: 'main', lane: 'native', budgetMicro: 100, inLegs: true };
  const x = await engineStart(t, { wire: (h) => h.provide('planner', { plan: () => plan }) });
  const w = await atWork(x, () => queueRun(x, { thread: x.thread() }));
  const now = x.clock.now();
  const mark = { runId: w.run.id, account: x.account, now, opensAt: now + HOUR };
  w.ctx.commit((tx) => beginShareWait(tx, mark));
  const parked = await w.end(waitFor(x, 'limit', PLAN_BUSY));
  assert.equal(parked.waitRef, PLAN_BUSY);
  x.e.workers.lookAgain(w.run.id);
  assert.equal(x.run(w.run.id).waitRef, PLAN_BUSY);
  await x.clock.advance(HOUR);
  await rest();
  assert.deepEqual(resumedBy(x), [null, 'limit']);
  assert.equal(x.run(w.run.id).lane, 'runtime');
  assert.equal(x.run(w.run.id).state, 'succeeded');
});

for (const [what, dayLimit] of [
  ['only a worker is missing', 10],
  ['the day has too little left meanwhile', 0.0005],
] as const)
  test(`mac_room.places: long work waits for room on the Mac by that name while every place is taken: ${what}`, async (t) => {
    const plan: RunPlan = {
      mode: 'ask',
      model: 'main',
      lane: 'native',
      budgetMicro: 1_000_000,
      inLegs: true,
    };
    const x = await engineStart(t, { wire: (h) => h.provide('planner', { plan: () => plan }) });
    x.limit('day', 10);
    x.limit('month', 100);
    const w = await atWork(x);
    // Its first stretch has cost something, so the second one needs as much.
    const held = w.ctx.budget.reserve({
      ...{ runId: w.run.id, stepId: 'stp_1', attempt: 1, amountMicro: 1000, priceVersion: 1 },
    });
    assert.ok(held.ok);
    w.ctx.budget.settle(held.id, {
      ...{ provider: 'p', model: 'm', input: 1, cachedRead: 0, cacheWrite: 0, output: 1, units: {} },
      ...{ requestBytes: 1, costMicro: 1000, estimated: false },
    });
    w.ctx.commit((tx) => void x.e.signals.nextLeg(tx, w.run.id));
    const until = x.clock.now() + 60_000;
    const ref = refOf('stp_room', { needs: 'limit', shown: 'mac_room', expiresAt: until });
    await w.end(waitFor(x, 'limit', ref, 60_000));
    const stands = (): unknown[] => {
      const { state, waitRef, waitUntil } = x.run(w.run.id);
      return [state, waitRef, waitUntil];
    };
    const waits = ['needs_owner', ref, until];
    assert.deepEqual(stands(), waits);

    const others = [];
    for (let i = 0; i < 4; i++) others.push(await atWork(x));
    assert.equal(x.e.workers.size, 4);
    x.limit('day', dayLimit);
    x.e.queue.pulse();
    await rest();
    const asked = () =>
      x.cards('notice').filter((c) => c.runId === w.run.id && c.body['code'] === 'long_work_waits');
    assert.equal(asked().length, 0, 'the owner is asked nothing');
    assert.deepEqual(stands(), waits, 'it keeps its name and its time');

    // Its minute is over and no place is free, which ends nothing.
    await x.clock.advance(61_000);
    await rest();
    assert.deepEqual(stands(), waits);
    assert.equal(x.worker.seen.length, 5);
    await others[0]?.end();
    assert.deepEqual(x.worker.seen.at(-1)?.resumed, { ref, by: 'limit' });
    assert.equal(x.run(w.run.id).state, 'succeeded');
    assert.equal(asked().length, 0);
  });

// R-637 point 5, the flap repair through the real resume path. A run parks on a plan sign-in (a `plan_busy` needs_owner
// with its wait mark). The lease loop re-reads every waiting run on each pulse (queue `#resumeWaiting`), and the end of
// the wait now asks the engine's `planBusyQueued` port — the same queued-owner question the gate began the wait with. So
// a still-queued owner message holds the wait with no churn, and the run goes on exactly once when the queue clears. The
// port is a plain switch here; the real planner-backed check is proved by the plan runtimes' own tests.
test('plan_busy.port', async (t) => {
  /** A worker that parks its run on the sign-in: writes the wait mark and comes to rest as a plan_busy needs_owner. */
  const parkOnSignIn = (x: EngineTest): void => {
    x.worker.next.push((ctx) => {
      ctx.commit((tx) => {
        ctx.takeInputs(tx);
        beginPlanWait(tx, ctx.run.id, x.account, x.clock.now());
      });
      return waitFor(x, 'limit', PLAN_BUSY);
    });
  };

  await t.test('held while the owner message is queued, then on exactly once when it clears', async (t) => {
    let queued = true;
    const x = await engineStart(t, { wire: (h) => h.provide('planBusyQueued', () => queued) });
    parkOnSignIn(x);
    const run = x.say(x.thread(), 'Look at the shop');
    await rest();
    assert.equal(x.run(run).state, 'needs_owner');
    assert.equal(x.worker.seen.length, 1, 'parked, no resume yet');

    // The lease loop looks again and again while the owner message is queued: the wait holds, the worker is not called.
    for (let i = 0; i < 3; i++) {
      x.e.queue.pulse();
      await rest();
    }
    assert.equal(x.worker.seen.length, 1, 'no resume while the owner message is queued');
    assert.equal(x.run(run).state, 'needs_owner');

    // The owner message leaves the queue: the next look lets the run on, exactly once.
    queued = false;
    x.e.queue.pulse();
    await rest();
    assert.deepEqual(resumedBy(x), [null, 'limit'], 'resumed exactly once when the queue cleared');
    assert.equal(x.run(run).state, 'succeeded');
  });

  await t.test('an owner message in the waiting run’s own thread resumes it at once', async (t) => {
    // The owner stays queued the whole time; only the message in the run's own thread may wake it, and it does, at once.
    const x = await engineStart(t, { wire: (h) => h.provide('planBusyQueued', () => true) });
    parkOnSignIn(x);
    const run = x.say(x.thread(), 'Look at the shop');
    await rest();
    assert.equal(x.run(run).state, 'needs_owner');

    x.say(x.run(run).threadId, 'and the stockroom');
    await rest();
    assert.deepEqual(resumedBy(x), [null, 'owner_message']);
    assert.equal(x.run(run).state, 'succeeded');
  });
});
