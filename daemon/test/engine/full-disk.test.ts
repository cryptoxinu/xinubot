import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Action } from '../../src/engine/module.ts';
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
import { DEVICE, codeIs } from '../support/temp-store.ts';

/** Every statement of these kinds fails, as on a full disk, until it is mended. */
function breakWrites(x: EngineTest, kinds: readonly RegExp[]): () => void {
  const { store } = x;
  const tx = store.tx.bind(store);
  store.tx = (fn) =>
    tx((t) => {
      const prepare = t.prepare.bind(t);
      t.prepare = (sql) => {
        if (kinds.some((k) => k.test(sql))) throw new Error('the disk is full');
        return prepare(sql);
      };
      try {
        return fn(t);
      } finally {
        t.prepare = prepare;
      }
    });
  return () => void (store.tx = tx);
}

/** Counts the sends that the engine begins. Without a wait between them it would never come back: it is closed then. */
function countTries(x: EngineTest): () => number {
  let tries = 0;
  const take = x.e.fence.takeAction.bind(x.e.fence);
  x.e.fence.takeAction = (...a) => {
    if (++tries === 200) x.e.queue.close();
    return take(...a);
  };
  return () => tries;
}

test('full_disk.due_send', async (t) => {
  const cardSend = async (t: TestContext): Promise<{ x: EngineTest; a: Action }> => {
    const x = await engineStart(t);
    setPolicy(x, 'undo_seconds', 0);
    const { action } = await draftSend(x, (await atWork(x)).ctx);
    return { x, a: action };
  };
  const askedAgain = async (t: TestContext): Promise<{ x: EngineTest; a: Action }> => {
    const x = await engineStart(t);
    const w = await atWork(x);
    await w.end();
    return { x, a: await x.e.effects.propose(x.draft(w, { payload: bytes('later') })) };
  };
  const dispatch = /UPDATE actions/;
  const CASES = [
    { name: 'the dispatch', begin: cardSend, on: [dispatch] },
    { name: 'the lease', begin: cardSend, on: [/INSERT INTO leases/] },
    { name: 'the dispatch and the end of the lease', begin: cardSend, on: [dispatch, /DELETE FROM leases/] },
    { name: 'the dispatch of what outlived its run', begin: askedAgain, on: [dispatch] },
  ];
  for (const { name, begin, on } of CASES)
    await t.test(name, async (t) => {
      const { x, a } = await begin(t);
      const tries = countTries(x);
      x.approve(a.id);
      const mend = breakWrites(x, on);
      await rest();
      assert.equal(tries(), 1, 'it waits before it tries again');
      // The owner is still answered meanwhile, and what that commits does not hurry the send.
      x.say(x.thread(), 'Are you there?');
      await rest();
      assert.equal(x.worker.seen.length, 2);
      assert.equal(tries(), 1);
      const after = async (ms: number): Promise<number> => {
        await x.clock.advance(ms);
        await rest();
        return tries();
      };
      assert.deepEqual([await after(1000), await after(9999), await after(1)], [2, 2, 3]);
      assert.deepEqual([await after(59_999), await after(1), await after(60_000)], [3, 4, 5]);
      assert.deepEqual([x.state(a.id), x.service.done.length], ['approved', 0]);
      mend();
      assert.equal(await after(60_000), 6);
      assert.deepEqual([x.state(a.id), x.service.done.length], ['confirmed', 1]);
    });
  await t.test('a lease that could not be given back keeps nobody out', async (t) => {
    const { x, a } = await cardSend(t);
    x.approve(a.id);
    const mend = breakWrites(x, [dispatch, /DELETE FROM leases/]);
    await rest();
    mend();
    await x.clock.advance(1000);
    await rest();
    assert.deepEqual([x.state(a.id), x.service.done.length], ['confirmed', 1]);
    const left = x.store.readTx((r) => r.prepare("SELECT id FROM leases WHERE kind = 'action'").all());
    assert.deepEqual(left, []);
  });
  await t.test('an Undo while it waits', async (t) => {
    const { x, a } = await cardSend(t);
    countTries(x);
    x.approve(a.id);
    const mend = breakWrites(x, [/INSERT INTO leases/]);
    await rest();
    x.tx((tx) => x.e.states.supersede(tx, a.id, 'undo'));
    mend();
    await x.clock.advance(60_000);
    await rest();
    assert.deepEqual([x.state(a.id), x.service.done.length], ['superseded', 0]);
  });
});

test('audit.one_notice', async (t) => {
  /** The audit log takes none of these entries until told otherwise. */
  const auditOf = (x: EngineTest): { fails(...kinds: string[]): void } => {
    let failing: string[] = [];
    const append = x.audit.append.bind(x.audit);
    x.audit.append = (tx, entry) => {
      if (failing.includes(entry.kind)) throw new Error('the disk is full');
      append(tx, entry);
    };
    return { fails: (...kinds) => void (failing = kinds) };
  };
  const told = (x: EngineTest): unknown => ({
    cards: x
      .cards('notice')
      .filter((c) => c.body['code'] === 'audit_broken')
      .map((c) => c.state),
    health: x.events('health.changed').map((h) => [h['component'], h['state']]),
  });
  const once = { cards: ['open'], health: [['audit', 'critical']] };
  const over = {
    cards: ['resolved'],
    health: [
      ['audit', 'critical'],
      ['audit', 'ok'],
    ],
  };

  await t.test('first the receipt, then the dispatch', async (t) => {
    const x = await engineStart(t);
    const audit = auditOf(x);
    const w = await atWork(x);
    const [a, b] = [await allowed(x, w), await allowed(x, w, { text: 'other', intentId: 'msg:other' })];
    audit.fails('receipt');
    assert.equal((await x.send(w.ctx, a.id)).state, 'confirmed');
    assert.deepEqual(told(x), once);
    audit.fails('receipt', 'dispatch');
    await assert.rejects(x.send(w.ctx, b.id), codeIs('tool_failed'));
    assert.deepEqual([told(x), x.state(b.id), x.service.done.length], [once, 'approved', 1]);
    audit.fails();
    assert.equal((await x.send(w.ctx, b.id)).state, 'confirmed');
    assert.deepEqual(told(x), over);
    await w.end();
  });
  await t.test('first a pause, and the next outage is told again', async (t) => {
    const x = await engineStart(t);
    x.thread();
    const audit = auditOf(x);
    audit.fails('pause');
    await x.e.pause(DEVICE);
    assert.deepEqual(told(x), once);
    await x.e.resume(DEVICE);
    assert.deepEqual(told(x), over);
    audit.fails('pause');
    await x.e.pause(DEVICE);
    assert.deepEqual((told(x) as typeof once).cards, ['resolved', 'open']);
  });
});
