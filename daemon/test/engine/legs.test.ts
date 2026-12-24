import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { RunContext, RunPlan } from '../../src/engine/module.ts';
import { LegEnded } from '../../src/engine/module.ts';
import { type EngineTest, atWork, engineStart, rest } from '../support/engine-start.ts';
import { DEVICE, codeIs } from '../support/temp-store.ts';

/** An engine whose planner says this much more than the built-in one. */
const planned = (t: TestContext, more: Partial<RunPlan>): Promise<EngineTest> =>
  engineStart(t, {
    wire: (h) =>
      h.provide('planner', {
        plan: (run) => ({ mode: 'ask', model: run.model, lane: 'native', budgetMicro: 1_000_000, ...more }),
      }),
  });

let digest = 0;
/** One tool step; without a digest it is like no other. */
const step = (
  ctx: RunContext,
  argsDigest = `d${++digest}`,
  status: 'done' | 'failed' = 'done',
): { id: string; n: number } => {
  const s = ctx.beginStep({ kind: 'tool', tool: 'x', operation: 'y', argsDigest });
  ctx.endStep(s.id, { status });
  return s;
};
const endedBy =
  (by: string) =>
  (e: unknown): boolean =>
    e instanceof LegEnded && e.by === by;
const nextLeg = (x: EngineTest, w: { ctx: RunContext }): number => {
  let leg = 0;
  w.ctx.commit((t) => {
    leg = x.e.signals.nextLeg(t, w.ctx.run.id);
  });
  return leg;
};
const stands = (x: EngineTest, id: string): unknown[] => {
  const { state, stateReason, stepLimit, leg } = x.run(id);
  return [state, stateReason, stepLimit, leg];
};

test('limits.of_the_plan', async (t) => {
  await t.test('a planner that says nothing: 50 steps, and they end the run', async (t) => {
    const x = await engineStart(t);
    const w = await atWork(x);
    assert.deepEqual(stands(x, w.run.id), ['running', undefined, 50, undefined]);
  });
  await t.test('its own number of steps ends the run', async (t) => {
    const x = await planned(t, { stepLimit: 3 });
    const w = await atWork(x);
    for (let i = 0; i < 3; i++) step(w.ctx);
    assert.throws(() => step(w.ctx), { name: 'LeaseLost' });
    assert.deepEqual(stands(x, (await w.end()).id), ['failed', 'step_limit', 3, undefined]);
  });
  await t.test('a run that works in no legs gets no next one', async (t) => {
    const x = await engineStart(t);
    const w = await atWork(x);
    assert.throws(() => nextLeg(x, w), codeIs('conflict'));
    assert.equal((await w.end()).state, 'succeeded');
  });
});

test('legs.counters', async (t) => {
  await t.test('the step limit ends the leg and not the run', async (t) => {
    const x = await planned(t, { stepLimit: 3, inLegs: true });
    const w = await atWork(x);
    assert.deepEqual([w.run.stepLimit, w.run.leg], [3, 1]);
    for (let i = 0; i < 3; i++) step(w.ctx);
    // It says so as often as it is asked, and the run stays with its worker.
    for (let i = 0; i < 2; i++) assert.throws(() => step(w.ctx), endedBy('step_limit'));
    assert.equal(w.ctx.signal.aborted, false);
    assert.deepEqual(stands(x, w.run.id), ['running', undefined, 3, 1]);

    assert.equal(nextLeg(x, w), 2);
    assert.deepEqual(
      [1, 2, 3].map(() => step(w.ctx).n),
      [4, 5, 6],
    );
    assert.throws(() => step(w.ctx), endedBy('step_limit'));
    assert.deepEqual(stands(x, w.run.id), ['running', undefined, 3, 2]);
    assert.equal(x.run(w.run.id).generation, w.run.generation);
    const legs = x.store.readTx((r) => r.prepare('SELECT leg FROM steps ORDER BY n').all([]));
    assert.deepEqual(
      legs.map((s) => s['leg']),
      [1, 1, 1, 2, 2, 2],
    );
    assert.equal((await w.end()).state, 'succeeded');
  });
  await t.test('equal calls and failures are counted for the leg', async (t) => {
    const x = await planned(t, { inLegs: true });
    const w = await atWork(x);
    step(w.ctx, 'same');
    step(w.ctx, 'same');
    nextLeg(x, w);
    step(w.ctx, 'same');
    step(w.ctx, 'same');
    step(w.ctx, 'same');
    assert.throws(() => step(w.ctx), endedBy('repeated_call'));
    nextLeg(x, w);
    for (let i = 0; i < 4; i++) step(w.ctx, undefined, 'failed');
    nextLeg(x, w);
    for (let i = 0; i < 5; i++) step(w.ctx, undefined, 'failed');
    assert.throws(() => step(w.ctx), endedBy('failure_limit'));
    assert.equal(x.run(w.run.id).state, 'running');
    assert.equal((await w.end()).state, 'succeeded');
  });
  await t.test('a worker that knows nothing of legs ends its run with the reason', async (t) => {
    const x = await planned(t, { stepLimit: 2, inLegs: true });
    x.worker.next.push((ctx) => {
      for (;;) step(ctx);
    });
    const id = x.say(x.thread(), 'Hello');
    await rest();
    assert.deepEqual(stands(x, id), ['failed', 'step_limit', 2, 1]);
  });
});

test('legs.wait', async (t) => {
  const x = await planned(t, { stepLimit: 1, inLegs: true });
  const w = await atWork(x);
  step(w.ctx);
  assert.equal((await w.end({ state: 'needs_owner', needs: 'question', ref: '', until: null })).leg, 1);
  assert.equal(
    x.tx((tx) => x.e.signals.nextLeg(tx, w.run.id)),
    2,
  );
  assert.equal(x.run(w.run.id).state, 'needs_owner', 'that alone does not wake it');
  const again = await atWork(x, () => x.say(w.run.threadId, 'Go on'));
  assert.deepEqual([again.run.id, again.run.leg], [w.run.id, 2]);
  assert.equal(step(again.ctx).n, 2);
  assert.throws(() => step(again.ctx), endedBy('step_limit'));
});

test('legs.crash', async (t) => {
  const x = await planned(t, { stepLimit: 3, inLegs: true });
  const w = await atWork(x);
  for (let i = 0; i < 3; i++) step(w.ctx);
  nextLeg(x, w);
  step(w.ctx);
  // It goes on in the same leg, whose steps still count.
  const again = async (): Promise<{ ctx: RunContext }> => {
    let ctx: RunContext | null = null;
    x.worker.next.push((c) => {
      ctx = c;
      return new Promise(() => undefined);
    });
    await x.crash();
    assert.ok(ctx !== null);
    return { ctx };
  };
  let now = await again();
  assert.deepEqual([now.ctx.run.leg, now.ctx.run.stepLimit, now.ctx.run.recoveries], [2, 3, 1]);
  step(now.ctx);
  step(now.ctx);
  assert.throws(() => step(now.ctx), endedBy('step_limit'));
  now = await again();
  now = await again();
  assert.equal(now.ctx.run.recoveries, 3);
  assert.throws(() => step(now.ctx), endedBy('step_limit'));
  // The three recoveries that make a crash loop are those of one leg too (R-338, point 5).
  assert.equal(nextLeg(x, now), 3);
  now = await again();
  assert.deepEqual(stands(x, w.run.id), ['running', undefined, 3, 3]);
  await again();
  await again();
  await x.crash();
  assert.deepEqual(stands(x, w.run.id), ['failed', 'crash_loop', 3, 3]);
});

test('legs.no_next_one', async (t) => {
  const after = async (t: TestContext, end: (x: EngineTest, id: string) => unknown, code: string) => {
    const x = await planned(t, { inLegs: true });
    const w = await atWork(x);
    end(x, w.run.id);
    assert.throws(() => x.tx((tx) => x.e.signals.nextLeg(tx, w.run.id)), codeIs(code));
    assert.throws(() => nextLeg(x, w), { name: 'LeaseLost' });
    await w.end();
    assert.throws(() => x.tx((tx) => x.e.signals.nextLeg(tx, w.run.id)), codeIs(code));
    assert.equal(x.run(w.run.id).leg, 1);
  };
  await t.test('after a stop', (t) => after(t, (x, id) => x.e.cancel(id, DEVICE), 'conflict'));
  await t.test('after a pause', (t) => after(t, (x) => void x.e.pause(DEVICE), 'paused'));
  await t.test('when what it commits with fails', async (t) => {
    const x = await planned(t, { stepLimit: 1, inLegs: true });
    const w = await atWork(x);
    step(w.ctx);
    const both = (): void =>
      w.ctx.commit((tx) => {
        x.e.signals.nextLeg(tx, w.run.id);
        throw new Error('on purpose');
      });
    assert.throws(both, /on purpose/);
    assert.throws(() => step(w.ctx), endedBy('step_limit'));
    assert.equal(x.run(w.run.id).leg, 1);
  });
});
