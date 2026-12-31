import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PLAN_BUSY, PLAN_BUSY_WAIT_MS, beginPlanWait } from '../../src/engine/plan-busy.ts';
import { atWork, rest } from '../support/engine-start.ts';
import { DOLLAR, HOUR, legsLab, legsOfRun } from '../support/legs-lab.ts';

// What the owner ordered goes on while they are away (R-707). No hour of ours ends it, and no silence of theirs.

test('legs.no_clock: work that brings something new goes on for more than a day, and nobody is asked', async (t) => {
  const x = await legsLab(t, { stepLimit: 3 });
  const w = await atWork(x);
  for (let hours = 0; hours < 26; hours += 4) {
    await x.clock.advance(4 * HOUR);
    assert.equal(x.leg(w.ctx), null, `after ${hours + 4} hours`);
  }
  assert.deepEqual(x.holds(w.run.id), []);
  assert.equal(x.run(w.run.id).state, 'running');
  assert.equal((await w.end()).state, 'succeeded');
});

test('legs.no_clock: a step that is at work when the eight hours are over is left to end', async (t) => {
  const x = await legsLab(t);
  const w = await atWork(x);
  await x.clock.advance(8 * HOUR - 60_000);
  const step = w.ctx.beginStep({ kind: 'tool', tool: 'x', operation: 'y', argsDigest: 'long' });
  await x.clock.advance(HOUR / 2);
  assert.equal(w.ctx.signal.aborted, false);
  w.ctx.endStep(step.id, { status: 'done' });
  assert.equal(x.toEnd(w.ctx), 'deadline');
  x.write(w.ctx);
  assert.equal(
    legsOfRun(w.ctx).next(() => undefined),
    null,
  );
  await w.end();
});

test('legs.no_clock: a question or a limit waits for the owner as long as they are away', async (t) => {
  const x = await legsLab(t, { stepLimit: 4 });
  const w = await atWork(x);
  const outcome = x.leg(w.ctx, { micro: 3 * DOLLAR });
  assert.ok(outcome !== null);
  await w.end(outcome);
  await x.clock.advance(40 * 24 * HOUR);
  assert.deepEqual([x.run(w.run.id).state, x.run(w.run.id).waitRef], ['needs_owner', 'budget']);
  assert.equal(x.holds(w.run.id).filter((c) => c.state === 'open').length, 1, 'with one card');
  const again = await atWork(x, () => x.limit(`run:${w.run.id}`, 9));
  assert.equal(again.run.id, w.run.id);
  await again.end();
});

test('legs.no_clock: what waited for a tap when its eight hours were over goes on after the update', async (t) => {
  const x = await legsLab(t, { stepLimit: 3 });
  const w = await atWork(x);
  await x.clock.advance(8 * HOUR);
  x.toEnd(w.ctx);
  x.write(w.ctx);
  await w.end({ state: 'needs_owner', needs: 'limit', ref: 'deadline', until: null });
  await rest();
  assert.notEqual(x.run(w.run.id).state, 'needs_owner');
});

test('legs.plan_busy: work in legs waits for a sign-in that the owner uses, and is not begun again and again', async (t) => {
  let isQueued = false;
  const x = await legsLab(t, {}, (h) => h.provide('planBusyQueued', () => isQueued));
  const w = await atWork(x);
  const owner = await atWork(x);
  x.tx((tx) => {
    tx.prepare("UPDATE runs SET plan_account = 'plan' WHERE id = ?").run([owner.run.id]);
    beginPlanWait(tx, w.run.id, 'plan', x.clock.now());
  });
  const stillWaits = async (why: string): Promise<void> => {
    for (let i = 0; i < 3; i += 1) {
      x.e.queue.pulse();
      await rest();
    }
    const { state, waitRef, generation } = x.run(w.run.id);
    assert.deepEqual([state, waitRef, generation], ['needs_owner', PLAN_BUSY, w.run.generation], why);
  };
  const until = x.clock.now() + PLAN_BUSY_WAIT_MS;
  await w.end({ state: 'needs_owner', needs: 'limit', ref: PLAN_BUSY, until });
  await stillWaits('while the owner is at work on it');
  isQueued = true;
  await owner.end();
  await stillWaits('while a message of the owner is queued for it');
  assert.deepEqual(x.holds(w.run.id), [], 'the owner is asked nothing');
  const again = await atWork(x, () => {
    isQueued = false;
    x.e.queue.pulse();
  });
  assert.deepEqual([again.run.id, again.run.leg], [w.run.id, 1]);
  assert.equal((await again.end()).state, 'succeeded');
});
