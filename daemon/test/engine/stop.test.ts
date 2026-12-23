import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MessageBlock } from '@xinu/proto';
import { STOP_WORDS } from '@xinu/proto/stop-words';
import { stopWordIn } from '../../src/engine/stop-words.ts';
import {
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
import { race, reasonOf } from '../support/race.ts';
import { codeIs } from '../support/temp-store.ts';

/** A pause as the owner sees it: two seconds at the most. */
async function pause(x: EngineTest): Promise<void> {
  const paused = x.e.pause('dev');
  await x.clock.advance(2000);
  await paused;
}

test('race.pause_dispatch', async (t) => {
  const cases = [
    { point: 'before_dispatch_commit', state: 'superseded', effects: 0 },
    { point: 'after_dispatch_commit', state: 'failed', effects: 0 },
    { point: 'before_effect_call', state: 'failed', effects: 0 },
    { point: 'after_effect_call', state: 'confirmed', effects: 1 },
    { point: 'before_receipt_commit', state: 'confirmed', effects: 1 },
  ];
  for (const { point, state, effects } of cases)
    await t.test(`a run's own send, paused ${point}`, async (t) => {
      const x = await engineStart(t);
      const w = await atWork(x);
      const a = await allowed(x, w);
      const pauses: Promise<void>[] = [];
      await race(
        point,
        () => x.send(w.ctx, a.id),
        () => pauses.push(x.e.pause('dev')),
      );
      assert.ok(w.ctx.signal.aborted);
      await w.end();
      await x.clock.advance(2000);
      await Promise.all(pauses);
      assert.deepEqual([x.state(a.id), x.service.done.length], [state, effects]);
      if (state === 'failed') assert.equal(x.action(a.id).stateReason, 'paused_before_call');
      assert.equal(x.run(w.run.id).state, 'cancelled');

      // Still paused after a restart, and nothing goes out then or on the resume.
      await x.crash();
      const waiting = x.say(x.thread(), 'Are you there?');
      await rest();
      assert.equal(x.run(waiting).state, 'queued');
      await x.e.resume('dev');
      await x.clock.advance(60_000);
      assert.equal(x.run(waiting).state, 'succeeded');
      assert.equal(x.service.done.length, effects);
    });
});

test('pause.barrier', async (t) => {
  await t.test('an effect that hangs has two seconds', async (t) => {
    const x = await engineStart(t);
    const w = await atWork(x);
    const a = await allowed(x, w);
    x.service.gate = new Promise(() => undefined);
    void x.send(w.ctx, a.id);
    await until('the effect is out', () => x.service.done.length === 1);
    const looks = x.service.looks;
    await pause(x);
    assert.equal(x.state(a.id), 'unconfirmed');
    assert.equal(x.run(w.run.id).state, 'outcome_unknown');
    await x.clock.advance(60_000);
    assert.equal(x.service.looks, looks, 'look-ups wait while paused');
    await x.e.resume('dev');
    await rest();
    assert.equal(x.state(a.id), 'confirmed');
    assert.equal(x.service.done.length, 1);
  });
  await t.test('nothing starts and nothing is dispatched after it', async (t) => {
    const x = await engineStart(t);
    setPolicy(x, 'undo_seconds', 0);
    const w = await atWork(x);
    const own = await allowed(x, w);
    const { action } = await draftSend(x, w.ctx, { text: 'from the card' });
    await pause(x);
    assert.equal(
      x.store.readTx((r) => r.prepare("SELECT value FROM meta WHERE key = 'paused'").get()?.['value']),
      '1',
    );
    await assert.rejects(x.send(w.ctx, own.id));
    // The owner can still answer; it is held.
    x.approve(action.id);
    await x.clock.advance(60_000);
    assert.deepEqual([x.state(action.id), x.action(action.id).undoUntil], ['approved', undefined]);
    // Deny, undo and resolve go on working.
    x.tx((tx) => x.e.states.supersede(tx, action.id, 'undone'));
    assert.deepEqual(x.service.done, []);
    assert.deepEqual(x.events('system.paused').length, 1);
    await x.e.pause('dev');
    assert.deepEqual(x.events('system.paused').length, 1);
    await x.e.resume('dev');
    await x.e.resume('dev');
    assert.deepEqual(x.events('system.resumed').length, 1);
    assert.deepEqual(
      x.audit.entries.map((e) => e.kind),
      ['pause', 'resume'],
    );
  });
});

test('race.cancel_dispatch', async (t) => {
  const cases = [
    { point: 'before_dispatch_commit', state: 'superseded', effects: 0 },
    { point: 'after_dispatch_commit', state: 'failed', effects: 0 },
    { point: 'after_effect_call', state: 'confirmed', effects: 1 },
  ];
  for (const { point, state, effects } of cases)
    for (const how of ['cancel', 'a stop word'])
      await t.test(`${how} ${point}`, async (t) => {
        const x = await engineStart(t);
        const w = await atWork(x);
        const a = await allowed(x, w);
        await race(
          point,
          () => x.send(w.ctx, a.id),
          () => (how === 'cancel' ? x.e.cancel(w.run.id, 'owner') : x.say(w.run.threadId, 'Stop!')),
        );
        await w.end();
        assert.deepEqual([x.state(a.id), x.service.done.length], [state, effects]);
        assert.equal(x.run(w.run.id).state, 'cancelled');
        assert.equal(allRuns(x).length, 1);
        // A finished run stays as it is.
        x.e.cancel(w.run.id, 'owner');
        assert.equal(x.run(w.run.id).state, 'cancelled');
      });
});

test('race.expiry_dispatch', async (t) => {
  const ms = 60_000;
  await t.test('expired first', async (t) => {
    const x = await engineStart(t);
    const w = await atWork(x);
    const a = await allowed(x, w, { expiresAt: x.clock.now() + ms });
    const [sent] = await race(
      'before_dispatch_commit',
      () => x.send(w.ctx, a.id),
      () => x.clock.advance(ms),
    );
    assert.equal(reasonOf(sent), 'conflict');
    assert.deepEqual([x.state(a.id), x.service.done.length], ['expired', 0]);
    await w.end();
  });
  await t.test('expired, and only the dispatch sees it', async (t) => {
    const x = await engineStart(t);
    const w = await atWork(x);
    const a = await allowed(x, w, { expiresAt: x.clock.now() + ms });
    x.e.queue.close();
    await x.clock.advance(ms);
    await assert.rejects(x.send(w.ctx, a.id), codeIs('approval_expired'));
    assert.deepEqual([x.state(a.id), x.service.done.length], ['expired', 0]);
  });
  await t.test('dispatched first', async (t) => {
    const x = await engineStart(t);
    const w = await atWork(x);
    const a = await allowed(x, w, { expiresAt: x.clock.now() + ms });
    await race(
      'after_dispatch_commit',
      () => x.send(w.ctx, a.id),
      () => x.clock.advance(ms),
    );
    assert.deepEqual([x.state(a.id), x.service.done.length], ['confirmed', 1]);
    await w.end();
  });
});

test('stop_words.table', async (t) => {
  const say = (text: string, more: object = {}): MessageBlock[] =>
    [{ type: 'text', text, inputKind: 'typed', ...more }] as MessageBlock[];
  for (const word of STOP_WORDS)
    for (const form of [word, word.toUpperCase(), ` ${word}! `, word.replace('dont', 'don\u2019t')])
      for (const inputKind of ['typed', 'spoken']) assert.equal(stopWordIn(say(form, { inputKind })), word);
  assert.equal(stopWordIn(say("No, don't.")), 'no dont');
  for (const no of [
    say('stop', { inputKind: 'pasted' }),
    say('stop', { ranges: [{ start: 0, end: 4, kind: 'pasted' }] }),
    say('stop', { ranges: [{ start: 0, end: 4, kind: 'quoted' }] }),
    say('stop the music at nine'),
    say('please stop'),
    say('waiting'),
    say(''),
    [...say('stop'), ...say('it')],
  ])
    assert.equal(stopWordIn(no), null, JSON.stringify(no));

  await t.test('while a question waits', async (t) => {
    for (const [word, state] of [
      ['stop', 'cancelled'],
      ['Cancel.', 'cancelled'],
      ['wait', 'succeeded'],
      ["don't", 'succeeded'],
    ] as const) {
      const x = await engineStart(t);
      const w = await atWork(x);
      const until = x.clock.now() + 60_000;
      assert.equal(
        (await w.end({ state: 'needs_owner', needs: 'question', ref: 'crd_1', until })).state,
        'needs_owner',
      );
      x.say(w.run.threadId, word);
      await rest();
      assert.deepEqual([word, x.run(w.run.id).state], [word, state]);
      assert.equal(allRuns(x).length, 1, 'no new run is queued');
    }
  });
  await t.test('a kill after the message was accepted', async (t) => {
    const x = await engineStart(t);
    const w = await atWork(x);
    x.tx((tx) =>
      tx.acceptOwnerMessage({
        ...{
          deviceId: 'dev',
          clientOpId: 'stop',
          threadId: w.run.threadId,
          blocks: say('stop'),
          stops: w.run.id,
        },
      }),
    );
    await x.crash();
    assert.deepEqual([x.run(w.run.id).state, x.run(w.run.id).stateReason], ['cancelled', 'stop_word']);
    assert.equal(x.worker.seen.length, 1);
    assert.equal(allRuns(x).length, 1);
  });
  await t.test('a run that waits its turn', async (t) => {
    const x = await engineStart(t);
    x.host.freeDiskBytes = 1;
    const thread = x.thread();
    const run = x.say(thread, 'Tell Sam');
    await rest();
    assert.equal(x.run(run).state, 'queued');
    x.say(thread, 'hold on');
    assert.deepEqual([x.run(run).state, allRuns(x).length], ['cancelled', 1]);
  });
});

test('cancel.tree', async (t) => {
  const x = await engineStart(t);
  x.service.canLook = false;
  x.limit('day', 10);
  x.limit('month', 100);
  const closed: string[] = [];
  x.e.leases.onExpire('tab', (l) => {
    closed.push(l.resource);
    return Promise.resolve();
  });
  const w = await atWork(x);
  const child = await atWork(x, () => {
    const id = x.e.newId('run');
    x.tx((tx) => {
      tx.prepare(
        `INSERT INTO runs (id, root_id, parent_id, thread_id, bot, space, source, mode, attended, state, model, lane,
           budget_micro, spent_micro, generation, created_at)
         SELECT ?, root_id, id, ?, bot, space, 'delegate', 'ask', 0, 'queued', '', 'native', 0, 0, 0, 1 FROM runs WHERE id = ?`,
      ).run([id, x.childThread(tx, w.run.threadId), w.run.id]);
      tx.append({ type: 'run.state', threadId: w.run.threadId, payload: { runId: id, state: 'queued' } });
    });
  });
  for (const r of [w, child]) {
    const got = r.ctx.budget.reserve({
      runId: r.run.id,
      stepId: 's',
      attempt: 1,
      amountMicro: 5,
      priceVersion: 1,
    });
    assert.ok(got.ok);
    x.e.leases.acquire({ kind: 'tab', runId: r.run.id, resource: r === w ? 'one' : 'two', ttlMs: 600_000 });
  }
  const a = await allowed(x, child);
  const b = await allowed(x, w, { intentId: 'msg:not-sent', text: 'not sent' });
  x.service.gate = new Promise(() => undefined);
  void x.send(child.ctx, a.id);
  await until('the effect is out', () => x.service.done.length === 1);

  x.e.cancel(w.run.id, 'owner');
  assert.ok(w.ctx.signal.aborted && child.ctx.signal.aborted, 'the signals fire at once');
  assert.throws(() => w.ctx.beginStep({ kind: 'model' }));
  await assert.rejects(x.send(w.ctx, b.id));
  assert.equal(x.state(b.id), 'superseded');
  await x.clock.advance(1999);
  assert.equal(x.run(child.run.id).state, 'running');
  await x.clock.advance(1);
  await rest();
  assert.deepEqual([x.run(w.run.id).state, x.run(child.run.id).state], ['cancelled', 'outcome_unknown']);
  assert.equal(x.state(a.id), 'unconfirmed');
  assert.equal(x.service.done.length, 1);
  const count = (sql: string): unknown => x.store.readTx((r) => r.prepare(sql).get()?.['n']);
  assert.equal(count("SELECT count(*) AS n FROM reservations WHERE state = 'held'"), 0);
  assert.equal(count('SELECT count(*) AS n FROM leases'), 0);
  assert.deepEqual(closed.sort(), ['one', 'two']);
});
