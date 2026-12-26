import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { watchFaults } from '../../src/engine/fault.ts';
import type { RunOutcome } from '../../src/engine/types.ts';
import { atWork, rest } from '../support/engine-start.ts';
import { DOLLAR, HOUR, type LegsTest, legsLab, legsOfRun } from '../support/legs-lab.ts';
import { DEVICE } from '../support/temp-store.ts';

/**
 * Every place between two transactions of a boundary. Within one nothing else of the process runs, so a stop that comes
 * then is the stop just after it.
 */
const POINTS = [
  'before_step_begin',
  'before_checkpoint_commit',
  'after_checkpoint_commit',
  'before_leg_commit',
  'after_leg_commit',
] as const;

const STOPS: Record<string, { stop: (x: LegsTest, id: string) => void; ended: string }> = {
  'the owner’s Stop': { stop: (x, id) => void x.e.cancel(id, DEVICE), ended: 'cancelled' },
  'a stop word': { stop: (x, id) => void x.say(x.run(id).threadId, 'stop'), ended: 'cancelled' },
  'a pause': { stop: (x) => void x.e.pause(DEVICE), ended: 'cancelled' },
};

async function stoppedAt(
  t: TestContext,
  point: string,
  stop: (x: LegsTest, id: string) => void,
): Promise<{ x: LegsTest; id: string; legs: number; steps: number }> {
  const x = await legsLab(t, { stepLimit: 3 });
  const w = await atWork(x);
  const { id } = w.run;
  // The boundary after the second leg, so that there is one before it that went well.
  assert.equal(x.leg(w.ctx), null);
  const count = (): number =>
    Number(
      x.store.readTx((r) => r.prepare('SELECT count(*) AS n FROM steps WHERE run_id = ?').get([id]))?.['n'],
    );
  let at: { legs: number; steps: number } | null = null;
  t.after(() => watchFaults(null));
  watchFaults((p) => {
    if (p !== point || at !== null || (point === 'before_step_begin' && count() < 6)) return;
    stop(x, id);
    at = { legs: x.legs(id).length, steps: count() };
  });
  let outcome: RunOutcome = { state: 'succeeded' };
  // As a worker does that has not heard of it yet: it tries all that comes next.
  const tries = [
    () => void x.toEnd(w.ctx),
    () => void x.write(w.ctx),
    () => void (outcome = legsOfRun(w.ctx).next(() => undefined) ?? outcome),
    () => void x.step(w.ctx),
  ];
  for (const go of tries)
    try {
      go();
    } catch (e) {
      assert.equal((e as Error).name, 'LeaseLost', String(e));
    }
  watchFaults(null);
  assert.ok(at !== null, `${point} was not passed`);
  await w.end(outcome);
  await rest();
  return { x, id, ...(at as { legs: number; steps: number }) };
}

for (const [what, { stop, ended }] of Object.entries(STOPS))
  test(`legs.stop: after ${what} no leg and no step begins`, async (t) => {
    for (const point of POINTS)
      await t.test(point, async (t) => {
        const { x, id, legs, steps } = await stoppedAt(t, point, stop);
        assert.equal(x.run(id).state, ended);
        assert.equal(x.legs(id).length, legs);
        const now = x.store.readTx((r) =>
          r.prepare('SELECT count(*) AS n FROM steps WHERE run_id = ?').get([id]),
        );
        assert.equal(now?.['n'], steps);
        assert.ok(x.legs(id).every((l) => l.endedBy !== undefined));
        // Nor after a restart, when the pause is over.
        await x.crash();
        await x.e.resume(DEVICE);
        await rest();
        assert.deepEqual([x.run(id).state, x.legs(id).length], [ended, legs]);
        assert.equal(x.holds(id).filter((c) => c.state === 'open').length, 0);
        assert.equal(x.lines(id).at(-1)?.['line'], 'Stopped.');
      });
  });

test('legs.stop: the end of a mandate or of the money at the boundary opens no leg', async (t) => {
  const table: Record<string, (x: LegsTest) => void> = {
    mandate: (x) => (x.mandate = { stands: 'mandate' }),
    budget: (x) => x.limit('day', 1),
  };
  for (const [why, change] of Object.entries(table))
    await t.test(why, async (t) => {
      const x = await legsLab(t, { stepLimit: 3 });
      const w = await atWork(x);
      assert.equal(x.leg(w.ctx, { micro: DOLLAR }), null);
      x.toEnd(w.ctx);
      x.write(w.ctx);
      t.after(() => watchFaults(null));
      // At the last moment before the transaction that would open it.
      watchFaults((p) => {
        if (p !== 'before_leg_commit') return;
        watchFaults(null);
        change(x);
      });
      const outcome = legsOfRun(w.ctx).next(() => assert.fail('it opened a leg'));
      assert.deepEqual(outcome, { state: 'needs_owner', needs: 'limit', ref: why, until: null });
      assert.equal(x.legs(w.run.id).length, 2);
    });
});

test('legs.stop: a step that hangs long after the deadline is ended from outside', async (t) => {
  const x = await legsLab(t);
  const w = await atWork(x);
  w.ctx.beginStep({ kind: 'tool', tool: 'x', operation: 'y', argsDigest: 'hangs' });
  await x.clock.advance(8 * HOUR + 14 * 60_000);
  assert.equal(w.ctx.signal.aborted, false);
  await x.clock.advance(60_000);
  assert.equal(w.ctx.signal.aborted, true);
  const { state, stateReason } = await w.end();
  assert.deepEqual([state, stateReason], ['out_of_budget', 'deadline']);
});
