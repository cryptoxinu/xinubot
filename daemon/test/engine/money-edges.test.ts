import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { NewUsage } from '../../src/engine/module.ts';
import {
  type EngineTest,
  atWork,
  engineStart,
  phone,
  rest,
  setPolicy,
  until,
} from '../support/engine-start.ts';
import { decision } from '../support/fake-gate.ts';
import { DEVICE, codeIs } from '../support/temp-store.ts';

const usage = (costMicro: number, o: Partial<NewUsage> = {}): NewUsage => ({
  ...{ provider: 'p', model: 'm', input: 1, cachedRead: 0, cacheWrite: 0, output: 1, units: {} },
  ...{ requestBytes: 4, costMicro, estimated: false, ...o },
});
async function limited(t: TestContext, day = 1): Promise<EngineTest> {
  const x = await engineStart(t);
  x.limit('day', day);
  x.limit('month', 100);
  return x;
}
const holds = (x: EngineTest): { state: string; limits: string; at: number }[] =>
  x.store.readTx((r) =>
    r
      .prepare('SELECT state, limits, created_at FROM reservations ORDER BY created_at')
      .all()
      .map((h) => ({ state: String(h['state']), limits: String(h['limits']), at: Number(h['created_at']) })),
  );

test('budget.held_over_a_pause', async (t) => {
  for (const end of ['the service answers late', 'nobody answers in time'])
    await t.test(end, async (t) => {
      const x = await limited(t);
      setPolicy(x, 'undo_seconds', 0);
      x.cost = 500;
      const w = await atWork(x);
      await w.end();
      // A write that costs something and that the engine sends, since its run is over.
      const a = await x.e.effects.propose(x.draft(w, { operation: 'write', to: '/notes' }));
      const answer = Promise.withResolvers<void>();
      x.service.gate = answer.promise;
      x.approve(a.id);
      await until('it is out', () => x.service.done.length === 1);
      const paused = x.e.pause(DEVICE);
      await x.clock.advance(2000);
      await paused;
      assert.equal(x.state(a.id), 'unconfirmed');
      await x.e.resume(DEVICE);
      await rest();
      assert.equal(x.state(a.id), 'confirmed');
      if (end === 'the service answers late') answer.resolve();
      else await x.clock.advance(20_000);
      await rest();
      assert.deepEqual(
        holds(x).map((h) => h.state),
        ['settled'],
      );
      assert.equal(x.run(w.run.id).spentMicro, 500);
      assert.equal(x.e.budget.report().limits.find((l) => l.limit === 'day')?.heldMicro, 0);
      assert.equal(x.service.done.length, 1);
    });
});

test('budget.no_negative_bill', async (t) => {
  const x = await limited(t);
  const w = await atWork(x);
  const ask = (attempt: number, amountMicro: number) =>
    w.ctx.budget.reserve({ runId: w.run.id, stepId: 's', attempt, amountMicro, priceVersion: 1 });
  const first = ask(1, 100_000);
  assert.ok(first.ok);
  for (const bill of [usage(-100_000), usage(0.5), usage(0, { assumedFreeMicro: -1 })])
    assert.throws(() => w.ctx.budget.settle(first.id, bill), codeIs('invalid_argument'));
  assert.deepEqual(
    holds(x).map((h) => h.state),
    ['held'],
  );
  w.ctx.budget.settle(first.id, usage(0));
  assert.equal(ask(2, 1_050_000).ok, false);
  await w.end();
});

test('budget.one_moment', async (t) => {
  const x = await limited(t);
  phone(x, 'UTC');
  const w = await atWork(x);
  const day = 24 * 60 * 60_000;
  const midnight = Math.ceil(x.clock.now() / day) * day;
  // Every look at the clock is a millisecond later than the one before, and the second one is in the next day.
  const looks: number[] = [];
  const now = x.clock.now.bind(x.clock);
  x.clock.now = () => midnight - 1 + (looks.push(0) - 1);
  const got = w.ctx.budget.reserve({
    ...{ runId: w.run.id, stepId: 's', attempt: 1, amountMicro: 1_000_000, priceVersion: 1 },
  });
  x.clock.now = now;
  assert.equal(looks.length, 1, 'it is checked, named and stored for one moment');
  assert.ok(got.ok);
  const [hold] = holds(x);
  assert.ok(hold !== undefined);
  const named = new Date(hold.at).toISOString().slice(0, 10);
  assert.ok(hold.limits.includes(`day:${named}`), `${hold.limits} at ${named}`);
  await w.end();
});

test('budget.private_thread', async (t) => {
  const x = await engineStart(t);
  for (const key of ['day', 'month']) x.limit(key, 100);
  x.limit('run', 0.001);
  const thread = x.thread();
  x.tx((tx) => tx.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([DEVICE, thread]));
  const w = await atWork(x, () => x.say(thread, 'Tell Sam that I am late'));
  const ask = (attempt: number, amountMicro: number) =>
    w.ctx.budget.reserve({ runId: w.run.id, stepId: 's', attempt, amountMicro, priceVersion: 1 });
  const first = ask(1, 800);
  assert.ok(first.ok);
  w.ctx.budget.settle(first.id, usage(800));
  assert.equal(ask(2, 800).ok, false);
  const told = x.store
    .readEvents({ after: 0, limit: 1000 })
    .filter((e) => e.type.startsWith('budget.'))
    .map((e) => [e.type, (e.payload as { limit: string }).limit, e.threadId]);
  assert.deepEqual(told, [
    ['budget.warning', 'run', thread],
    ['budget.reached', 'run', thread],
  ]);
  await w.end();

  // What is said of a limit of everything names no thread.
  x.limit('run', 1000);
  x.limit('day', 0.001);
  const next = await atWork(x, () => x.say(thread, 'And now?'));
  const no = next.ctx.budget.reserve({
    ...{ runId: next.run.id, stepId: 's', attempt: 1, amountMicro: 800, priceVersion: 1 },
  });
  assert.equal(no.ok, false);
  const last = x.store.readEvents({ after: 0, limit: 1000 }).findLast((e) => e.type === 'budget.reached');
  assert.deepEqual([(last?.payload as { limit: string }).limit, last?.threadId ?? null], ['day', null]);
  await next.end();
});

test('budget.ended_run', async (t) => {
  const x = await engineStart(t);
  for (const key of ['day', 'month']) x.limit(key, 1);
  const w = await atWork(x);
  const ask = { runId: w.run.id, stepId: 's', attempt: 1, amountMicro: 5, priceVersion: 1 };
  const first = x.e.budget.reserve(ask);
  assert.ok(first.ok);
  x.e.budget.settle(first.id, null);
  await w.end();
  assert.throws(() => x.e.budget.reserve({ ...ask, attempt: 2 }), codeIs('conflict'));
  const holds = x.store.readTx((r) =>
    r.prepare("SELECT count(*) AS n FROM reservations WHERE state = 'held'").get(),
  );
  assert.equal(holds?.['n'], 0);

  // What the engine itself sends for a run that is over may still cost something.
  setPolicy(x, 'undo_seconds', 0);
  x.cost = 5;
  const a = await x.e.effects.propose(
    x.draft(w, { operation: 'write', to: '/notes', decision: decision('ask') }),
  );
  x.approve(a.id);
  await rest();
  assert.equal(x.state(a.id), 'confirmed');
});
