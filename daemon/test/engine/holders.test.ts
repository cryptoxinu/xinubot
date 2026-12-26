import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Action, RunContext } from '../../src/engine/module.ts';
import {
  type EngineTest,
  allowed,
  atWork,
  bytes,
  draftSend,
  engineStart,
  rest,
  setPolicy,
} from '../support/engine-start.ts';
import { decision } from '../support/fake-gate.ts';
import { race } from '../support/race.ts';
import { codeIs } from '../support/temp-store.ts';
import { LeaseLost } from '../../src/engine/types.ts';

const WAYS = ["the run's own context", 'the port'] as const;
/** Both ways in which code can ask for a dispatch: what the worker holds, and the port. */
const dispatchBy = (
  x: EngineTest,
  way: (typeof WAYS)[number],
  ctx: RunContext,
  id: string,
): Promise<Action> =>
  way === 'the port'
    ? x.e.effects.dispatch(id, (key) => x.service.effect(key, 'by the port', x.clock.now()))
    : x.send(ctx, id);

test('holder.card_send', async (t) => {
  for (const way of WAYS) {
    await t.test(`${way}, inside the undo time`, async (t) => {
      const x = await engineStart(t);
      const w = await atWork(x);
      const { action } = await draftSend(x, w.ctx);
      x.approve(action.id);
      await assert.rejects(dispatchBy(x, way, w.ctx, action.id), codeIs('conflict'));
      assert.deepEqual([x.state(action.id), x.service.done.length], ['approved', 0]);
      // The time that the owner has to take it back goes on, and then the engine sends it.
      await x.clock.advance(9999);
      assert.equal(x.service.done.length, 0);
      await x.clock.advance(1);
      await rest();
      assert.deepEqual([x.state(action.id), x.service.done.length], ['confirmed', 1]);
      await w.end();
    });
    await t.test(`${way}, when the undo time is over`, async (t) => {
      const x = await engineStart(t);
      setPolicy(x, 'undo_seconds', 0);
      const w = await atWork(x);
      const { action } = await draftSend(x, w.ctx);
      x.e.queue.close();
      x.approve(action.id);
      await assert.rejects(dispatchBy(x, way, w.ctx, action.id), codeIs('conflict'));
      assert.equal(x.service.done.length, 0);
    });
    await t.test(`${way}, held after a crash`, async (t) => {
      const x = await engineStart(t);
      const w = await atWork(x);
      const { action } = await draftSend(x, w.ctx);
      x.approve(action.id);
      let refused: unknown = null;
      x.worker.usual = async (ctx) => {
        refused = await dispatchBy(x, way, ctx, action.id).catch((e: unknown) => e);
        return { state: 'succeeded' };
      };
      await x.crash();
      await rest();
      assert.ok(codeIs('conflict')(refused), String(refused));
      assert.deepEqual([x.state(action.id), x.service.done.length], ['approved', 0]);
      x.tx((tx) => x.e.signals.sendNow(tx, action.id));
      await rest();
      assert.deepEqual([x.state(action.id), x.service.done.length], ['confirmed', 1]);
    });
  }
  await t.test('a check before it that fails takes nothing from the owner', async (t) => {
    const x = await engineStart(t);
    const w = await atWork(x);
    const { action } = await draftSend(x, w.ctx);
    x.approve(action.id);
    x.precheck = () => Promise.reject(new Error('no such chat'));
    await assert.rejects(x.send(w.ctx, action.id), codeIs('conflict'));
    assert.equal(x.state(action.id), 'approved');
    await w.end();
  });
  await t.test('allowed by the policy, its run sends it', async (t) => {
    const x = await engineStart(t);
    const w = await atWork(x);
    const a = await allowed(x, w, { operation: 'card_send' });
    assert.equal((await x.send(w.ctx, a.id)).state, 'confirmed');
    await w.end();
  });
});

test('holder.other_run', async (t) => {
  for (const ended of [false, true])
    await t.test(ended ? 'after its own run ended' : 'while both work', async (t) => {
      const x = await engineStart(t);
      const [one, two] = [await atWork(x), await atWork(x)];
      assert.equal(one.run.generation, two.run.generation);
      const a = await allowed(x, two);
      if (ended) await one.end();
      await assert.rejects(x.send(one.ctx, a.id), (e) => e instanceof LeaseLost);
      assert.deepEqual([x.state(a.id), x.service.done.length], ['approved', 0]);
      if (!ended) await one.end();
      assert.equal((await x.send(two.ctx, a.id)).state, 'confirmed');
      await two.end();
    });
});

test('undo.each_guard_alone', async (t) => {
  const begin = async (t: TestContext) => {
    const x = await engineStart(t);
    const w = await atWork(x);
    const { action } = await draftSend(x, w.ctx);
    return { x, w, id: action.id };
  };
  await t.test('the dispatch transaction, when the pass is wrong', async (t) => {
    const { x, w, id } = await begin(t);
    x.e.queue.close();
    x.approve(id);
    const lease = x.tx((tx) => x.e.fence.takeAction(tx, id, 120_000));
    assert.ok(lease !== null);
    const { effects } = x.e;
    const spec = { tool: 'fixture', operation: 'card_send', timeoutMs: 1000, by: 'engine' } as const;
    const run = (): Promise<never> => Promise.reject(new Error('it was called'));
    await assert.rejects(effects.dispatchOwned(id, lease, { ...spec, run }), codeIs('conflict'));
    assert.deepEqual([x.state(id), x.service.done.length], ['approved', 0]);
    await w.end();
  });
  await t.test('the pass, before it asks for anything', async (t) => {
    const { x, w, id } = await begin(t);
    let leases = 0;
    const takeAction = x.e.fence.takeAction.bind(x.e.fence);
    x.e.fence.takeAction = (...a) => {
      // A pass that is wrong would ask without an end.
      if (++leases === 20) x.e.queue.close();
      return takeAction(...a);
    };
    x.approve(id);
    await x.clock.advance(9999);
    x.e.queue.pulse();
    await rest();
    assert.equal(leases, 0);
    await x.clock.advance(1);
    await rest();
    assert.deepEqual([leases, x.state(id)], [1, 'confirmed']);
    await w.end();
  });
});

test('action_lease.one_holder', async (t) => {
  const begin = async (t: TestContext) => {
    const x = await engineStart(t);
    setPolicy(x, 'undo_seconds', 0);
    const w = await atWork(x);
    const { action } = await draftSend(x, w.ctx);
    x.e.queue.close();
    x.approve(action.id);
    return { x, id: action.id };
  };
  const spec = {
    ...{ tool: 'fixture', operation: 'card_send', timeoutMs: 1000, by: 'engine' as const },
    run: () => Promise.resolve({ level: 'submitted' as const, ref: {}, at: 1 }),
  };
  await t.test('a second holder', async (t) => {
    const { x, id } = await begin(t);
    const take = (): string | null => x.tx((tx) => x.e.fence.takeAction(tx, id, 1000));
    const first = take();
    assert.ok(first !== null);
    assert.equal(take(), null);
    await assert.rejects(x.e.effects.dispatchOwned(id, 'lse_of_nobody', spec), (e) => e instanceof LeaseLost);
    assert.equal(x.state(id), 'approved');
    assert.equal((await x.e.effects.dispatchOwned(id, first, spec)).state, 'confirmed');
  });
  await t.test('a lease that has run out', async (t) => {
    const { x, id } = await begin(t);
    const lease = x.tx((tx) => x.e.fence.takeAction(tx, id, 1000));
    assert.ok(lease !== null);
    await x.clock.advance(1000);
    await assert.rejects(x.e.effects.dispatchOwned(id, lease, spec), (e) => e instanceof LeaseLost);
    assert.equal(x.state(id), 'approved');
    // Somebody else may take it now, and the first can no longer use his.
    assert.ok(x.tx((tx) => x.e.fence.takeAction(tx, id, 1000)) !== null);
    await assert.rejects(x.e.effects.dispatchOwned(id, lease, spec), (e) => e instanceof LeaseLost);
  });
});

test('dispatch.paid_reserves', async (t) => {
  const x = await engineStart(t);
  for (const key of ['day', 'month']) x.limit(key, 1);
  x.cost = 1000;
  const w = await atWork(x);
  const a = await allowed(x, w, { operation: 'write', to: '/notes' });
  const held: unknown[] = [];
  await race(
    'before_effect_call',
    () => x.send(w.ctx, a.id),
    () =>
      held.push(x.store.readTx((r) => r.prepare('SELECT state, amount_micro AS n FROM reservations').all())),
  );
  assert.deepEqual(
    held.flat().map((r) => ({ ...(r as object) })),
    [{ state: 'held', n: 1000 }],
  );
  assert.equal(x.run(w.run.id).spentMicro, 1000);
  await w.end();
});

test('approve.only_what_was_allowed', async (t) => {
  const x = await engineStart(t);
  const w = await atWork(x);
  for (const answer of ['ask', 'block'] as const)
    for (const by of ['policy', 'grant:g1'] as const) {
      const a = await w.ctx.effects.propose(
        x.draft(w.ctx, {
          decision: decision(answer),
          payload: bytes(`${answer} ${by}`),
          intentId: `msg:${answer}-${by}`,
        }),
      );
      assert.throws(
        () => x.tx((tx) => x.e.states.approve(tx, a.id, by, { run: w.run.generation })),
        codeIs('needs_approval'),
      );
      assert.equal(x.state(a.id), 'proposed');
    }
  await w.end();
});
