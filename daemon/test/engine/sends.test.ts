import assert from 'node:assert/strict';
import { test } from 'node:test';
import { XinuError } from '../../src/errors.ts';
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
  until,
} from '../support/engine-start.ts';
import { decision } from '../support/fake-gate.ts';
import { race, reasonOf } from '../support/race.ts';
import { codeIs } from '../support/temp-store.ts';

const newest = (x: EngineTest, runId: string): Action => {
  const id = x.f.store?.readTx((r) =>
    r.prepare('SELECT max(id) AS id FROM actions WHERE run_id = ?').get([runId]),
  )?.['id'];
  return x.action(String(id));
};

test('intent.one_send', async (t) => {
  const x = await engineStart(t);
  x.service.canLook = false;
  x.service.mode = 'lose';
  const intentId = 'msg:one';
  const first = await atWork(x);
  const lost = await allowed(x, first, { intentId });
  const sent = x.send(first.ctx, lost.id);
  await rest();
  assert.equal(x.state(lost.id), 'unconfirmed');
  x.service.mode = 'ok';

  /** The same send comes again, and nothing goes out. */
  const refused = async (w: AtWork, o: Parameters<typeof allowed>[2]): Promise<void> => {
    const a = await allowed(x, w, o);
    await assert.rejects(x.send(w.ctx, a.id), codeIs('duplicate_unresolved'));
    assert.deepEqual([x.state(a.id), x.action(a.id).stateReason], ['superseded', 'duplicate_unresolved']);
    const again = newest(x, a.runId);
    assert.deepEqual([again.state, again.intentId, again.digest], ['proposed', a.intentId, a.digest]);
    assert.deepEqual(again.decision.earlier, [lost.id]);
    assert.equal(x.gate.asked.at(-1)?.actionId, again.id);
    assert.equal(x.service.done.length, 1);
    await w.end();
  };
  await t.test('a new draft in a later run', async () =>
    refused(await atWork(x), { intentId, text: 'I am late, sorry' }),
  );
  await t.test('a retried step', async () => refused(await atWork(x), { intentId, stepId: 'stp_again' }));
  await t.test('the same text for another purpose', async () =>
    refused(await atWork(x), { intentId: 'msg:two', text: ' see you AT  noon ' }),
  );
  await t.test('a second bot', async () => {
    const thread = x.thread();
    x.tx((tx) => tx.prepare("UPDATE threads SET bot = 'other' WHERE id = ?").run([thread]));
    await refused(await atWork(x, () => x.say(thread, 'Tell Sam')), { intentId });
  });
  await t.test('after a restart and a purge', async () => {
    await x.crash();
    x.tx((tx) => x.e.purge.blank(tx, lost.id, 'tmb_1'));
    await refused(await atWork(x), { intentId });
  });
  await t.test('without an intent', async () => {
    const w = await atWork(x);
    await assert.rejects(w.ctx.effects.propose(x.draft(w.ctx, { intentId: '' })), codeIs('invalid_argument'));
    await w.end();
  });
  assert.equal(x.service.done.length, 1);
  void sent;
});

test('race.same_intent', async (t) => {
  const pairs = {
    'one intent': [
      { intentId: 'msg:one', text: 'one' },
      { intentId: 'msg:one', text: 'two' },
    ],
    'one text': [{ intentId: 'msg:one' }, { intentId: 'msg:two', stepId: 'stp_two' }],
  } as const;
  for (const [name, [first, second]] of Object.entries(pairs))
    for (const order of ['A first', 'B first', 'B before the commit of A', 'B before the receipt of A'])
      await t.test(`${name}, ${order}`, async (t) => {
        const x = await engineStart(t);
        const w = await atWork(x);
        let a = await allowed(x, w, first);
        let b = await allowed(x, w, second);
        if (order === 'B first') [a, b] = [b, a];
        const go = (id: string) => () => x.send(w.ctx, id);
        const receipt = Promise.withResolvers<void>();
        x.service.gate = receipt.promise;
        let both: Promise<unknown>;
        if (order.startsWith('B before')) {
          const point = order.endsWith('commit of A') ? 'before_dispatch_commit' : 'after_dispatch_commit';
          both = race(point, go(a.id), go(b.id));
          if (point.startsWith('before')) [a, b] = [b, a];
        } else {
          const first = go(a.id)();
          await until('the first is out', () => x.service.done.length === 1);
          both = Promise.allSettled([first, go(b.id)()]);
        }
        await until('one is refused', () => x.state(b.id) === 'superseded');
        receipt.resolve();
        await both;
        assert.deepEqual([x.state(a.id), x.state(b.id)], ['confirmed', 'superseded']);
        assert.equal(x.action(b.id).stateReason, 'duplicate_unresolved');
        assert.deepEqual(
          x.service.done.map((d) => d.key),
          [a.id],
        );
        await w.end();
      });
});

test('dispatch.stricter', async (t) => {
  await t.test('ask', async (t) => {
    const x = await engineStart(t);
    const w = await atWork(x);
    const a = await allowed(x, w);
    x.gate.second = () => decision('ask', { rules: [{ step: 3, ruleId: 'always_ask' }] });
    await assert.rejects(x.send(w.ctx, a.id), (e) => {
      const { code, details } = e as { code: string; details: { actionId: string } };
      return code === 'needs_approval' && details.actionId === newest(x, w.run.id).id;
    });
    const b = newest(x, w.run.id);
    assert.deepEqual([x.state(a.id), x.action(a.id).stateReason], ['superseded', 'stricter']);
    assert.deepEqual([b.state, b.intentId, b.digest, b.stepId], ['proposed', a.intentId, a.digest, a.stepId]);
    assert.deepEqual([b.decision.answer, b.facts, b.labels], ['ask', a.facts, a.labels]);
    assert.deepEqual(
      x.cards('approval').map((c) => c.actionId),
      [b.id],
    );
    assert.deepEqual(x.service.done, []);
    // The owner answers, and it goes once.
    x.approve(b.id);
    await x.send(w.ctx, b.id);
    assert.equal(x.service.done.length, 1);
    await w.end();
  });
  await t.test('block', async (t) => {
    const x = await engineStart(t);
    const w = await atWork(x);
    const a = await allowed(x, w);
    x.gate.second = () => decision('block');
    await assert.rejects(x.send(w.ctx, a.id), codeIs('policy_blocked'));
    assert.deepEqual([x.state(a.id), newest(x, w.run.id).id], ['superseded', a.id]);
    assert.deepEqual([x.service.done, x.cards('approval')], [[], []]);
    await w.end();
  });
  await t.test('no card can be made', async (t) => {
    const x = await engineStart(t);
    const w = await atWork(x);
    const a = await allowed(x, w);
    x.gate.second = () => decision('ask');
    x.gate.failsToAsk = true;
    await assert.rejects(x.send(w.ctx, a.id), codeIs('tool_failed'));
    assert.equal(newest(x, w.run.id).state, 'superseded');
    await w.end();
  });
  await t.test('the send of a draft', async (t) => {
    const x = await engineStart(t);
    setPolicy(x, 'undo_seconds', 0);
    const w = await atWork(x);
    const { action } = await draftSend(x, w.ctx);
    // An earlier copy came up after the owner had signed.
    x.gate.refuse = (a) => {
      if (a.id === action.id) x.gate.despite.delete(a.id);
    };
    const earlier = await allowed(x, w, { text: 'another', intentId: action.intentId ?? '' });
    x.service.mode = 'lose';
    x.service.canLook = false;
    void x.send(w.ctx, earlier.id);
    await rest();
    x.approve(action.id);
    await rest();
    assert.deepEqual(
      [x.state(action.id), x.action(action.id).stateReason],
      ['superseded', 'duplicate_unresolved'],
    );
    assert.equal(newest(x, w.run.id).id, earlier.id);
    assert.deepEqual([x.service.done.length, x.cards('approval')], [1, []]);
  });
});

test('race.stricter_kill', async (t) => {
  for (const point of ['before_reask_commit', 'after_reask_commit'])
    await t.test(point, async (t) => {
      const x = await engineStart(t);
      const w = await atWork(x);
      const a = await allowed(x, w);
      x.gate.second = () => decision('ask');
      const held = race(
        point,
        () => x.send(w.ctx, a.id),
        () => x.crash(),
      );
      const [, crashed] = await held;
      assert.equal(reasonOf(crashed), null);
      assert.equal(x.state(a.id), 'superseded');
      const b = newest(x, w.run.id);
      assert.equal(b.id === a.id, point.startsWith('before'));
      assert.equal(b.state, 'superseded');
      assert.deepEqual([x.service.done, x.cards('approval')], [[], []]);
    });
  await t.test('after_reask_commit, and its run has ended', async (t) => {
    const x = await engineStart(t);
    const w = await atWork(x);
    await w.end();
    const a = await x.e.effects.propose(x.draft(w, {}));
    x.gate.refuse = () => {
      throw new XinuError('duplicate_unresolved', 'an earlier copy', { earlier: [a.id] });
    };
    await race(
      'after_reask_commit',
      async () => {
        x.approve(a.id);
        await rest(40);
      },
      () => x.crash(),
    );
    const b = newest(x, w.run.id);
    assert.deepEqual([x.state(a.id), b.id === a.id, b.state], ['superseded', false, 'superseded']);
    assert.deepEqual([x.service.done, x.cards('approval')], [[], []]);
  });
});
