import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Action } from '../../src/engine/module.ts';
import {
  type AtWork,
  type EngineTest,
  allowed,
  atWork,
  draftSend,
  engineStart,
  rest,
  setPolicy,
} from '../support/engine-start.ts';
import { race, reasonOf, settled } from '../support/race.ts';
import { DEVICE, codeIs } from '../support/temp-store.ts';

/** What the card's "Undo" does (L13b). */
const undo = (x: EngineTest, id: string): void => x.tx((t) => x.e.states.supersede(t, id, 'undone'));

async function waiting(t: TestContext, seconds?: number): Promise<{ x: EngineTest; w: AtWork; a: Action }> {
  const x = await engineStart(t);
  if (seconds !== undefined) setPolicy(x, 'undo_seconds', seconds);
  const w = await atWork(x);
  const { action } = await draftSend(x, w.ctx);
  return { x, w, a: action };
}

test('undo.times', async (t) => {
  for (const seconds of [undefined, 0, 10, 30])
    await t.test(`undo_seconds ${seconds ?? 'not set'}`, async (t) => {
      const ms = (seconds ?? 10) * 1000;
      const { x, w, a } = await waiting(t, seconds);
      const at = x.clock.now();
      x.approve(a.id);
      assert.equal(x.action(a.id).undoUntil, at + ms);
      if (ms > 0) {
        await rest();
        assert.equal(x.state(a.id), 'approved');
        await x.clock.advance(ms - 100);
        await rest();
        assert.deepEqual([x.state(a.id), x.service.done.length], ['approved', 0]);
        await x.clock.advance(200);
      }
      await rest();
      assert.deepEqual([x.state(a.id), x.service.done.length], ['confirmed', 1]);
      assert.throws(() => undo(x, a.id), codeIs('conflict'));
      await w.end();
    });
  for (const after of [0, 9900])
    await t.test(`undone after ${after} ms`, async (t) => {
      const { x, w, a } = await waiting(t);
      x.approve(a.id);
      await x.clock.advance(after);
      undo(x, a.id);
      await x.clock.advance(60_000);
      await rest();
      assert.deepEqual([x.state(a.id), x.action(a.id).stateReason], ['superseded', 'undone']);
      assert.deepEqual(x.service.done, []);
      await w.end();
    });
  await t.test('an action of a grant has none', async (t) => {
    const { x, w } = await waiting(t);
    const a = await w.ctx.effects.propose(x.draft(w.ctx, { text: 'by a grant' }));
    x.tx((tx) => x.e.states.approve(tx, a.id, 'grant:g1', { run: w.run.generation }));
    assert.equal(x.action(a.id).undoUntil, undefined);
    assert.equal((await x.send(w.ctx, a.id)).state, 'confirmed');
    const signed = await allowed(x, w, { text: 'by the owner', by: 'owner', intentId: 'msg:signed' });
    assert.equal(signed.undoUntil, undefined);
    await w.end();
  });
});

test('race.undo_dispatch', async (t) => {
  // The moment is the last one: the time is over and the send has begun.
  const cases = [
    { point: 'before_action_lease_commit', goes: false },
    { point: 'after_action_lease_commit', goes: false },
    { point: 'before_dispatch_commit', goes: false },
    { point: 'after_dispatch_commit', goes: true },
    { point: 'before_receipt_commit', goes: true },
  ];
  for (const { point, goes } of cases)
    await t.test(`undo ${point}, from two devices`, async (t) => {
      const { x, w, a } = await waiting(t);
      x.approve(a.id);
      const undone: PromiseSettledResult<unknown>[] = [];
      await race(
        point,
        async () => {
          await x.clock.advance(10_000);
          await rest();
        },
        async () => {
          undone.push(await settled(() => undo(x, a.id)), await settled(() => undo(x, a.id)));
        },
      );
      await rest();
      assert.deepEqual(undone.map(reasonOf), goes ? ['conflict', 'conflict'] : [null, 'conflict']);
      assert.equal(x.state(a.id), goes ? 'confirmed' : 'superseded');
      assert.equal(x.service.done.length, goes ? 1 : 0);
      await w.end();
    });
});

test('undo.crash_and_pause', async (t) => {
  const held = async (x: EngineTest, id: string): Promise<void> => {
    await x.clock.advance(60_000);
    await rest();
    assert.deepEqual(
      [x.state(id), x.action(id).undoUntil, x.service.done.length],
      ['approved', undefined, 0],
    );
  };
  for (const after of [0, 5000, 9999, 10_000])
    for (const what of ['kill', 'pause'] as const)
      await t.test(`${what} after ${after} ms`, async (t) => {
        const { x, a } = await waiting(t);
        x.approve(a.id);
        // The time is over and nothing was dispatched: the clock moved while the daemon could not work.
        if (after === 10_000) {
          x.e.queue.close();
          await x.clock.advance(after);
          x.e.queue.begin();
        } else await x.clock.advance(after);
        if (what === 'kill') await x.crash();
        else {
          const paused = x.e.pause(DEVICE);
          await x.clock.advance(2000);
          await paused;
          assert.equal(x.state(a.id), 'approved');
          assert.throws(() => x.tx((tx) => x.e.signals.sendNow(tx, a.id)), codeIs('paused'));
          await x.crash();
          await x.e.resume(DEVICE);
        }
        await held(x, a.id);

        // "Send now" sends once, and asks for no new signature.
        x.tx((tx) => x.e.signals.sendNow(tx, a.id));
        await rest();
        assert.deepEqual([x.state(a.id), x.service.done.length], ['confirmed', 1]);
        assert.throws(() => x.tx((tx) => x.e.signals.sendNow(tx, a.id)), codeIs('conflict'));
      });
  await t.test('after the approval has expired', async (t) => {
    const { x, a } = await waiting(t);
    x.approve(a.id);
    await x.crash();
    await x.clock.advance(61 * 60_000);
    await rest();
    assert.equal(x.state(a.id), 'expired');
    assert.throws(() => x.tx((tx) => x.e.signals.sendNow(tx, a.id)), codeIs('approval_expired'));
    assert.equal(x.service.done.length, 0);
  });
  await t.test('what is not held is not sent now', async (t) => {
    const { x, w, a } = await waiting(t);
    assert.throws(() => x.tx((tx) => x.e.signals.sendNow(tx, a.id)), codeIs('conflict'));
    const own = await allowed(x, w, { text: 'mine', by: 'owner', intentId: 'msg:mine' });
    assert.throws(() => x.tx((tx) => x.e.signals.sendNow(tx, own.id)), codeIs('conflict'));
    await w.end();
  });
  await t.test('approved while paused', async (t) => {
    const { x, a } = await waiting(t);
    const paused = x.e.pause(DEVICE);
    await x.clock.advance(2000);
    await paused;
    x.approve(a.id);
    await x.e.resume(DEVICE);
    await held(x, a.id);
  });
});

test('race.send_now', async (t) => {
  await t.test('twice', async (t) => {
    const { x, a } = await waiting(t);
    x.approve(a.id);
    await x.crash();
    x.tx((tx) => x.e.signals.sendNow(tx, a.id));
    assert.throws(() => x.tx((tx) => x.e.signals.sendNow(tx, a.id)), codeIs('conflict'));
    await rest();
    assert.equal(x.service.done.length, 1);
  });
  for (const [point, sent] of [
    ['before_dispatch_commit', 0],
    ['after_dispatch_commit', 0],
    ['after_effect_call', 1],
  ] as const)
    await t.test(`against a pause ${point}`, async (t) => {
      const { x, a } = await waiting(t);
      x.approve(a.id);
      await x.crash();
      await race(
        point,
        async () => {
          x.tx((tx) => x.e.signals.sendNow(tx, a.id));
          await rest();
        },
        () => x.e.pause(DEVICE),
      );
      await x.clock.advance(2000);
      await x.e.resume(DEVICE);
      await x.clock.advance(60_000);
      await rest();
      assert.equal(x.service.done.length, sent);
      const state = {
        before_dispatch_commit: 'approved',
        after_dispatch_commit: 'failed',
        after_effect_call: 'confirmed',
      };
      assert.equal(x.state(a.id), state[point]);
      assert.equal(x.action(a.id).undoUntil !== undefined, point !== 'before_dispatch_commit');
    });
  await t.test('a pause first', async (t) => {
    const { x, a } = await waiting(t);
    x.approve(a.id);
    const paused = x.e.pause(DEVICE);
    assert.throws(() => x.tx((tx) => x.e.signals.sendNow(tx, a.id)), codeIs('paused'));
    await x.clock.advance(2000);
    await paused;
    assert.equal(x.service.done.length, 0);
  });
});
