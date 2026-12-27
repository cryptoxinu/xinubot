import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { ALL, kept, ofBot, ofTree } from '../../src/engine/usage.ts';
import { type AtWork, allRuns, atWork, rest } from '../support/engine-start.ts';
import { DOLLAR, HOUR, type LegsTest, legsLab, legsOfRun } from '../support/legs-lab.ts';

/** What all legs keep at this moment. */
const keeps = (x: LegsTest): number => x.store.readTx((r) => kept(r, ALL));
const asks = (w: AtWork, amountMicro: number) =>
  w.ctx.budget.reserve({ runId: w.run.id, stepId: 'more', attempt: 1, amountMicro, priceVersion: 1 });
const waitsFor = (x: LegsTest, id: string): unknown[] => {
  const { state, waitRef, leg } = x.run(id);
  return [state, waitRef, leg];
};

/** Two runs that have spent a dollar each, at the end of their first legs, on a day with room for one leg more. */
async function two(t: TestContext): Promise<{ x: LegsTest; a: AtWork; b: AtWork }> {
  const x = await legsLab(t, { stepLimit: 3 });
  x.limit('day', 3.5);
  const a = await atWork(x);
  const b = await atWork(x);
  for (const { ctx } of [a, b]) {
    x.spend(ctx, DOLLAR);
    x.toEnd(ctx);
    x.write(ctx);
  }
  assert.equal(keeps(x), 0, 'a first leg keeps nothing');
  return { x, a, b };
}
const opens = (w: AtWork) => legsOfRun(w.ctx).next(() => undefined);

test('legs.reserved: of two runs one takes the last of the day, and the other goes on when that one is over', async (t) => {
  const { x, a, b } = await two(t);
  assert.equal(opens(a), null);
  assert.equal(keeps(x), DOLLAR, 'in the transaction that opens it, and before any request');
  const no = opens(b);
  assert.deepEqual(no, { state: 'needs_owner', needs: 'limit', ref: 'budget', until: null });
  await b.end(no ?? undefined);
  assert.deepEqual(waitsFor(x, b.run.id), ['needs_owner', 'budget', 1]);
  assert.equal(x.legs(b.run.id).length, 1);

  // It ends without having used what it kept, and nobody has to say so.
  let ended: Promise<unknown> = Promise.resolve();
  const next = await atWork(x, () => (ended = a.end()));
  await ended;
  assert.equal(next.run.id, b.run.id);
  assert.equal(keeps(x), 0);
  assert.equal(opens(next), null);
  assert.deepEqual([x.run(b.run.id).leg, keeps(x)], [2, DOLLAR]);
});

test('legs.reserved: the run itself uses what it keeps, and what it spends is not counted twice', async (t) => {
  const { x, a, b } = await two(t);
  assert.equal(opens(a), null);
  const other = asks(b, 0.6 * DOLLAR);
  assert.ok(!other.ok && other.limit === 'day', 'another one gets none of it');
  assert.equal(other.spent, 3 * DOLLAR);
  x.spend(a.ctx, 0.4 * DOLLAR);
  assert.equal(keeps(x), 0.6 * DOLLAR);
  // While a request is out its own hold takes the place of that much.
  const out = asks(a, 0.6 * DOLLAR);
  assert.ok(out.ok);
  assert.equal(keeps(x), 0);
  a.ctx.budget.settle(out.id, null);
  assert.equal(keeps(x), 0.6 * DOLLAR);
  // More than it kept is a request like any other.
  const more = asks(a, 1.2 * DOLLAR);
  assert.ok(!more.ok && more.limit === 'day');
  const whole = asks(a, 1.1 * DOLLAR);
  assert.ok(whole.ok);
  a.ctx.budget.settle(whole.id, null);
  const limits = x.e.budget.report().limits.find((l) => l.limit === 'day');
  assert.deepEqual([limits?.heldMicro, limits?.leftMicro], [0.6 * DOLLAR, 0.5 * DOLLAR]);
  // It counts under the limits of its bot and of its run as well.
  const under = x.store.readTx((r) => [
    kept(r, ofBot('primary')),
    kept(r, ofTree(a.run.id)),
    kept(r, ofTree(b.run.id)),
  ]);
  assert.deepEqual(under, [0.6 * DOLLAR, 0.6 * DOLLAR, 0]);
});

test('legs.reserved: a new day begins with what a leg from the day before keeps', async (t) => {
  const { x, a } = await two(t);
  assert.equal(opens(a), null);
  const next = await atWork(x, () => {
    x.clock.set(24 * HOUR);
    x.say(x.thread(), 'Good morning');
  });
  assert.equal(keeps(x), DOLLAR);
  const no = asks(next, 2.6 * DOLLAR);
  assert.ok(!no.ok && no.limit === 'day');
  assert.ok(asks(next, 2.5 * DOLLAR).ok);
});

test('legs.reserved: it ends with a stop', async (t) => {
  const { x, a } = await two(t);
  assert.equal(opens(a), null);
  assert.equal(keeps(x), DOLLAR);
  x.e.cancel(a.run.id, 'owner');
  await a.end();
  assert.deepEqual([x.run(a.run.id).state, keeps(x)], ['cancelled', 0]);
});

test('legs.reserved: a crash leaves it once to the run that goes on, and it ends with that one', async (t) => {
  const { x, a, b } = await two(t);
  assert.equal(opens(a), null);
  x.spend(a.ctx, 0.25 * DOLLAR);
  // The other one is over, so that the start takes up one run.
  await b.end();
  const again = await atWork(x, () => x.crash());
  assert.deepEqual([again.run.id, again.run.leg, keeps(x)], [a.run.id, 2, 0.75 * DOLLAR]);
  // What its process had held is counted in full, and comes out of the same money.
  assert.ok(asks(again, 0.5 * DOLLAR).ok);
  const last = await atWork(x, () => x.crash());
  assert.deepEqual([last.run.leg, keeps(x)], [2, 0.25 * DOLLAR]);
  await last.end({ state: 'failed', reason: 'x' });
  assert.equal(keeps(x), 0);
  assert.equal(allRuns(x).filter((r) => r.state === 'running').length, 0);
});

test('legs.reserved: work that waits for money keeps none, and goes on when there is room for the rest of its leg', async (t) => {
  const { x, a } = await two(t);
  assert.equal(opens(a), null);
  const no = asks(a, 2 * DOLLAR);
  assert.ok(!no.ok);
  await a.end({ state: 'out_of_budget', limit: no.limit });
  assert.deepEqual(waitsFor(x, a.run.id), ['needs_owner', 'budget', 2]);
  assert.equal(keeps(x), 0);
  const again = await atWork(x, () => x.limit('day', 9));
  assert.deepEqual([again.run.id, keeps(x)], [a.run.id, DOLLAR]);
  // Where no model answers the leg only pauses, and what it keeps stays.
  await again.end({ state: 'needs_owner', needs: 'limit', ref: 'provider', until: x.clock.now() + HOUR });
  await rest();
  assert.deepEqual([...waitsFor(x, a.run.id), keeps(x)], ['needs_owner', 'provider', 2, DOLLAR]);
});
