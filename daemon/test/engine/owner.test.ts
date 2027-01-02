import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { InputEvent, RunOutcome } from '../../src/engine/module.ts';
import {
  type AtWork,
  type EngineTest,
  allRuns,
  allowed,
  atWork,
  draftSend,
  engineStart,
  rest,
  setPolicy,
  until,
} from '../support/engine-start.ts';
import { crashAt } from '../support/race.ts';
import { DEVICE, typed } from '../support/temp-store.ts';

const HOUR = 60 * 60_000;
const reviewOf = (x: EngineTest, ref: string): RunOutcome => ({
  ...{ state: 'needs_owner', needs: 'draft_review', ref, until: x.clock.now() + 24 * HOUR },
});
/** The next worker of the run reads its inputs and is done. */
function readNext(x: EngineTest): InputEvent[] {
  const read: InputEvent[] = [];
  x.worker.next.push((ctx) => {
    ctx.commit((t) => void read.push(...ctx.takeInputs(t)));
    return { state: 'succeeded' };
  });
  return read;
}
const actionLeases = (x: EngineTest): unknown =>
  x.store.readTx((r) => r.prepare("SELECT count(*) AS n FROM leases WHERE kind = 'action'").get()?.['n']);

test('owner_dispatch.paths', async (t) => {
  const begin = async (t: Parameters<typeof engineStart>[0]): Promise<{ x: EngineTest; w: AtWork }> => {
    const x = await engineStart(t);
    setPolicy(x, 'undo_seconds', 0);
    return { x, w: await atWork(x) };
  };
  await t.test('approved after its run has ended', async (t) => {
    const { x, w } = await begin(t);
    const { action } = await draftSend(x, w.ctx);
    const ended = await w.end();
    assert.equal(x.state(action.id), 'proposed');
    x.approve(action.id);
    await rest();
    assert.deepEqual([x.state(action.id), x.service.done.map((d) => d.key)], ['confirmed', [action.id]]);
    assert.deepEqual(x.run(w.run.id), ended);
    assert.deepEqual([allRuns(x).length, x.worker.seen.length, actionLeases(x)], [1, 1, 0]);
  });
  await t.test('approved while its run waits, and while it works', async (t) => {
    const { x, w } = await begin(t);
    const one = await draftSend(x, w.ctx, { text: 'one', intentId: 'msg:one' });
    x.approve(one.action.id);
    await rest();
    const read: InputEvent[] = [];
    w.ctx.commit((tx) => void read.push(...w.ctx.takeInputs(tx)));
    assert.deepEqual(read, [{ kind: 'action_result', actionId: one.action.id, state: 'confirmed' }]);

    const two = await draftSend(x, w.ctx, { text: 'two', intentId: 'msg:two' });
    await w.end(reviewOf(x, two.draftId));
    x.approve(two.action.id);
    await rest();
    // The result of the send alone resumes nothing; the end of the draft does.
    assert.equal(x.run(w.run.id).state, 'needs_owner');
    const later = readNext(x);
    x.tx((tx) => x.e.signals.reviewEnded(tx, { ref: two.draftId, state: 'sent', actionId: two.action.id }));
    x.e.queue.pulse();
    await rest();
    assert.deepEqual(
      later.map((i) => i.kind),
      ['action_result', 'draft'],
    );
    assert.equal(x.run(w.run.id).state, 'succeeded');
    assert.deepEqual(x.service.texts(), ['one', 'two']);
  });
  for (const [point, effects, state] of [
    ['after_action_lease_commit', 0, 'approved'],
    ['before_dispatch_commit', 0, 'approved'],
    ['after_dispatch_commit', 0, 'failed'],
    ['after_effect_call', 1, 'confirmed'],
  ] as const)
    await t.test(`killed ${point}`, async (t) => {
      const { x, w } = await begin(t);
      const { action } = await draftSend(x, w.ctx);
      await w.end();
      await crashAt(
        point,
        async () => {
          x.approve(action.id);
          await rest();
        },
        () => x.crash(),
      );
      await rest();
      assert.deepEqual([x.state(action.id), x.service.done.length, actionLeases(x)], [state, effects, 0]);
      if (state === 'approved') {
        assert.equal(x.action(action.id).undoUntil, undefined);
        x.tx((tx) => x.e.signals.sendNow(tx, action.id));
        await rest();
        assert.deepEqual([x.state(action.id), x.service.done.length], ['confirmed', 1]);
      }
    });
  await t.test('a limit, an audit log that fails: held, and offered again', async (t) => {
    const { x, w } = await begin(t);
    const { action } = await draftSend(x, w.ctx);
    process.env['XINU_FAULT_FAIL'] = 'audit';
    x.approve(action.id);
    await rest();
    delete process.env['XINU_FAULT_FAIL'];
    assert.deepEqual([x.state(action.id), x.action(action.id).undoUntil], ['approved', undefined]);
    await x.clock.advance(60_000);
    assert.equal(x.service.done.length, 0);
    x.tx((tx) => x.e.signals.sendNow(tx, action.id));
    await rest();
    assert.equal(x.service.done.length, 1);
    await w.end();
  });
});

test('ask_again.run_ended', async (t) => {
  await t.test('goes once, with no undo time', async (t) => {
    const x = await engineStart(t);
    const w = await atWork(x);
    await w.end();
    const a = await x.e.effects.propose(x.draft(w, {}));
    x.approve(a.id);
    assert.equal(x.action(a.id).undoUntil, undefined);
    await rest();
    assert.deepEqual([x.state(a.id), x.service.done.length], ['confirmed', 1]);
    assert.deepEqual([allRuns(x).length, x.worker.seen.length], [1, 1]);
  });
  await t.test('where a send would be held it expires', async (t) => {
    const x = await engineStart(t);
    const w = await atWork(x);
    await w.end();
    const a = await x.e.effects.propose(x.draft(w, {}));
    x.e.queue.close();
    x.approve(a.id);
    await x.crash();
    assert.deepEqual([x.state(a.id), x.service.done.length], ['expired', 0]);
  });
  await t.test('what its run was to send is superseded with it', async (t) => {
    const x = await engineStart(t);
    const w = await atWork(x);
    const a = await allowed(x, w, { by: 'owner' });
    const b = await w.ctx.effects.propose(x.draft(w.ctx, { text: 'other', intentId: 'msg:other' }));
    await w.end();
    assert.deepEqual([x.state(a.id), x.state(b.id), x.service.done.length], ['superseded', 'superseded', 0]);
    assert.throws(() => x.approve(b.id));
  });
});

test('wait.unknown_send', async (t) => {
  for (const how of [
    'the owner says it went',
    'the owner says it failed, and it goes later',
    'the wait ends',
  ])
    await t.test(how, async (t) => {
      const x = await engineStart(t);
      setPolicy(x, 'undo_seconds', 0);
      x.service.canLook = false;
      x.service.gate = new Promise(() => undefined);
      const w = await atWork(x);
      const { action, draftId } = await draftSend(x, w.ctx);
      await w.end(reviewOf(x, draftId));
      x.approve(action.id);
      await until('it is out', () => x.service.done.length === 1);
      await x.clock.advance(20_000);
      await x.clock.advance(30_000);
      await rest();
      assert.deepEqual([x.state(action.id), x.run(w.run.id).state], ['unconfirmed', 'needs_owner']);
      assert.equal(x.cards('notice').filter((c) => c.actionId === action.id && c.state === 'open').length, 1);

      const read = readNext(x);
      if (how === 'the wait ends') {
        await x.clock.jump(24 * HOUR);
        await rest();
        assert.equal(x.worker.seen.at(-1)?.resumed?.by, 'expired');
        assert.equal(x.state(action.id), 'unconfirmed');
        assert.equal(x.run(w.run.id).state, 'outcome_unknown');
      } else {
        const went = how === 'the owner says it went';
        x.tx((tx) => x.e.states.resolve(tx, action.id, went ? 'confirmed' : 'failed', 'owner'));
        await rest();
        assert.equal(x.cards('notice').find((c) => c.actionId === action.id)?.state, 'resolved');
        assert.equal(x.run(w.run.id).state, 'needs_owner');
        if (!went) {
          x.service.gate = null;
          const again = await x.e.effects.propose(
            x.draft(w, { operation: 'card_send', stepId: 'stp_card', intentId: action.intentId ?? '' }),
          );
          x.approve(again.id);
          await rest();
          assert.deepEqual([x.state(again.id), x.service.done.length], ['confirmed', 2]);
        }
        x.tx((tx) => x.e.signals.reviewEnded(tx, { ref: draftId, state: 'sent' }));
        x.e.queue.pulse();
        await rest();
        assert.equal(x.worker.seen.at(-1)?.resumed?.by, 'draft');
        assert.equal(x.run(w.run.id).state, 'succeeded');
      }
      assert.ok(read.length > 0);
      assert.equal(x.worker.seen.length, 2, 'it went on once');
    });
});

test('owner_later: one that is left stays for the next run also when this one ends before it has read anything', async (t) => {
  const x = await engineStart(t);
  const thread = x.thread();
  const ids = (): string[] =>
    x.store.readTx((r) =>
      r
        .prepare("SELECT id FROM messages WHERE thread_id = ? AND role = 'owner' ORDER BY n")
        .all([thread])
        .map((m) => String(m['id'])),
    );
  x.worker.next.push((ctx) => {
    const later = ids().slice(1);
    ctx.commit((tx) => {
      ctx.leaveInputs(tx, later);
    });
    return { state: 'failed', reason: 'provider_not_allowed' };
  });
  const next = readNext(x);
  // Both wait when the run begins, so without that word it would end with both of them read.
  x.tx((tx) => {
    for (const [clientOpId, text] of [
      ['one', 'Tell Sam that I am late'],
      ['two', 'And book a table'],
    ] as const)
      tx.acceptOwnerMessage({ deviceId: DEVICE, clientOpId, threadId: thread, blocks: typed(text) });
  });
  x.e.notify(thread);
  await until('the next run has read it', () => next.length > 0);
  assert.deepEqual(next, [{ kind: 'owner_message', messageId: ids()[1] }]);
  await rest();
  assert.deepEqual(
    allRuns(x).map((r) => r.state),
    ['failed', 'succeeded'],
  );
});

test('owner_later: a message that a worker leaves for the next run is read by that one, once', async (t) => {
  const x = await engineStart(t);
  const thread = x.thread();
  const w = await atWork(x, () => x.say(thread, 'Tell Sam that I am late'));
  for (const text of ['And book a table', 'For two']) x.say(thread, text);
  const waiting = (): string[] =>
    x.store.readTx((r) =>
      r
        .prepare('SELECT id FROM messages WHERE thread_id = ? AND run_id IS NULL ORDER BY n')
        .all([thread])
        .map((m) => String(m['id'])),
    );
  const [first = '', second = ''] = waiting();
  const read: InputEvent[] = [];
  w.ctx.commit((tx) => void read.push(...w.ctx.takeInputs(tx, [second])));
  assert.deepEqual(read, [{ kind: 'owner_message', messageId: first }]);
  assert.deepEqual(waiting(), [second], 'it still waits');
  const next = readNext(x);
  assert.equal((await w.end()).state, 'succeeded');
  await until('the next run has read it', () => next.length > 0);
  assert.deepEqual(next, [{ kind: 'owner_message', messageId: second }]);
  await rest();
  assert.equal(allRuns(x).length, 2, 'and no third one begins');
});
