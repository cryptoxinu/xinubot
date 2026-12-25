import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { MessageBlock, Receipt } from '@xinu/proto';
import { STOP_WORDS } from '@xinu/proto/stop-words';
import { expectedBackAt } from '../../src/engine/module.ts';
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
import { CARD, DEVICE, codeIs } from '../support/temp-store.ts';

/** A pause as the owner sees it: two seconds at the most. */
async function pause(x: EngineTest): Promise<void> {
  const paused = x.e.pause(DEVICE);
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
        () => pauses.push(x.e.pause(DEVICE)),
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
      await x.e.resume(DEVICE);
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
    await x.e.resume(DEVICE);
    await rest();
    assert.equal(x.state(a.id), 'confirmed');
    assert.equal(x.service.done.length, 1);
  });
  await t.test('an effect that listens to its signal has them too, and its result is recorded', async (t) => {
    for (const how of ['pause', 'cancel'] as const)
      for (const answers of [true, false]) {
        const x = await engineStart(t);
        const w = await atWork(x);
        const a = await allowed(x, w);
        let cutAt: number | null = null;
        const answer = Promise.withResolvers<Receipt>();
        let out = false;
        const sent = w.ctx.effects.dispatch(a.id, (_, signal) => {
          signal.addEventListener('abort', () => {
            cutAt = x.clock.now();
            answer.reject(new Error('aborted'));
          });
          out = true;
          return answer.promise;
        });
        await until('the effect is out', () => out);
        const from = x.clock.now();
        const stopped = how === 'pause' ? x.e.pause(DEVICE) : x.e.cancel(w.run.id, 'owner');
        await x.clock.advance(1999);
        assert.equal(cutAt, null, `cut off by the ${how}`);
        if (answers) answer.resolve({ level: 'submitted', ref: {}, at: x.clock.now() });
        await rest();
        await x.clock.advance(1);
        await Promise.all([sent, stopped]);
        // After a cancel it is looked up at once, and the service knows nothing of it; look-ups wait for a resume.
        const cut = how === 'pause' ? 'unconfirmed' : 'failed';
        assert.deepEqual([x.state(a.id), cutAt], answers ? ['confirmed', null] : [cut, from + 2000]);
        await w.end();
      }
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
    await x.e.pause(DEVICE);
    assert.deepEqual(x.events('system.paused').length, 1);
    await x.e.resume(DEVICE);
    await x.e.resume(DEVICE);
    assert.deepEqual(x.events('system.resumed').length, 1);
    assert.deepEqual(
      x.audit.entries.map((e) => e.kind),
      ['pause', 'resume'],
    );
  });
});

test('pause.of_an_update: what waits for the owner is still waiting on the new build, and only then', async (t) => {
  const waiting = async (
    t: TestContext,
    by: string,
  ): Promise<{ x: EngineTest; id: string; draft: string }> => {
    const x = await engineStart(t);
    const w = await atWork(x);
    const { draftId } = await draftSend(x, w.ctx);
    const until = x.clock.now() + 24 * 60 * 60_000;
    await w.end({ state: 'needs_owner', needs: 'draft_review', ref: draftId, until });
    const paused = x.e.pause(by);
    await x.clock.advance(2000);
    await paused;
    return { x, id: w.run.id, draft: draftId };
  };
  for (const by of ['update', 'rollback'])
    await t.test(by, async (t) => {
      const { x, id, draft } = await waiting(t, by);
      assert.equal(x.run(id).state, 'needs_owner');
      await x.crash();
      assert.equal(x.run(id).state, 'needs_owner');
      await x.e.resume(by);
      x.tx((tx) => x.e.signals.reviewEnded(tx, { ref: draft, state: 'discarded' }));
      x.e.queue.pulse();
      await until('it goes on', () => x.run(id).state === 'succeeded');
    });
  await t.test('the owner', async (t) => {
    const { x, id } = await waiting(t, DEVICE);
    assert.equal(x.run(id).state, 'cancelled');
  });
  await t.test('the owner in the middle of an update', async (t) => {
    const { x, id } = await waiting(t, 'update');
    await pause(x);
    assert.equal(x.run(id).state, 'cancelled');
  });
});

test('pause.expected_back', async (t) => {
  const MINUTE = 60_000;
  const back = (x: EngineTest): number | null => x.store.readTx((r) => expectedBackAt(r, x.clock.now()));
  const paused = async (x: EngineTest, at?: number): Promise<void> => {
    const ended = x.e.pause(DEVICE, at);
    await x.clock.advance(2000);
    await ended;
  };

  await t.test('told with the pause, kept over a restart, gone with the resume', async (t) => {
    const x = await engineStart(t);
    const at = x.clock.now() + 10 * MINUTE;
    assert.equal(back(x), null);
    await paused(x, at);
    assert.equal(back(x), at);
    assert.deepEqual(x.events('system.paused'), [{ by: DEVICE, nextExpectedAt: at }]);
    assert.deepEqual(x.audit.entries.at(-1), { kind: 'pause', body: { by: DEVICE, expectedBackAt: at } });
    await x.crash();
    assert.equal(back(x), at);
    await x.e.resume(DEVICE);
    assert.equal(back(x), null);
    // The next pause says nothing of the time of the last one.
    await paused(x);
    assert.equal(back(x), null);
    assert.deepEqual(x.events('system.paused').at(-1), { by: DEVICE });
    assert.deepEqual(x.events('system.resumed'), [{ by: DEVICE }]);
  });
  await t.test('while it is paused already', async (t) => {
    const x = await engineStart(t);
    await paused(x);
    const first = x.clock.now() + 10 * MINUTE;
    await paused(x, first);
    // The same again, and one without a time, as a repeat is: neither changes anything.
    await paused(x, first);
    await paused(x);
    assert.equal(back(x), first);
    await paused(x, first + MINUTE);
    assert.equal(back(x), first + MINUTE);
    assert.deepEqual(x.events('system.paused'), [
      ...[{ by: DEVICE }, { by: DEVICE, nextExpectedAt: first }],
      { by: DEVICE, nextExpectedAt: first + MINUTE },
    ]);
  });
  await t.test('a time that is over is no longer given out', async (t) => {
    const x = await engineStart(t);
    await paused(x, x.clock.now() + MINUTE);
    await x.clock.advance(MINUTE);
    assert.equal(back(x), null);
  });
  await t.test('a time that is no use does not stand in the way of the pause', async (t) => {
    for (const at of [0, -1, 1.5 + 2 ** 41, NaN, Infinity]) {
      const x = await engineStart(t);
      await paused(x, at);
      assert.deepEqual([x.e.barrier, back(x)], [true, null]);
      assert.deepEqual(x.events('system.paused'), [{ by: DEVICE }]);
    }
  });
  await t.test('it commits with the operation that asked for it', async (t) => {
    const x = await engineStart(t);
    const at = x.clock.now() + 10 * MINUTE;
    const both = (): void =>
      x.tx((tx) => {
        x.e.pauseSwitch.write(tx, true, DEVICE, at);
        throw new Error('on purpose');
      });
    assert.throws(both, /on purpose/);
    assert.deepEqual([x.e.barrier, back(x), x.events('system.paused')], [false, null, []]);
    x.tx((tx) => x.e.pauseSwitch.write(tx, true, DEVICE, at));
    await x.e.pauseSwitch.after();
    assert.deepEqual([x.e.barrier, back(x)], [true, at]);
  });
});

test('pause.one_transaction', async (t) => {
  const op = (clientOpId: string) =>
    ({ deviceId: DEVICE, clientOpId, route: 'POST /pause', bodyDigest: 'd' }) as const;
  /** As the gateway does it: the switch and the answer of the operation in one transaction. */
  const turn = (x: EngineTest, on: boolean, id: string, fails = false): { repeated: boolean } =>
    x.store.runOp(op(id), (tx) => {
      x.e.pauseSwitch.write(tx, on, DEVICE);
      if (fails) throw new Error('on purpose');
      return { status: 200, response: { paused: on } };
    });
  const stands = (x: EngineTest): unknown[] => [
    x.store.readTx((r) => r.prepare("SELECT value FROM meta WHERE key = 'paused'").get()?.['value']),
    x.e.barrier,
    ...[x.events('system.paused').length, x.events('system.resumed').length],
  ];

  await t.test('a throw between the switch and the operation', async (t) => {
    const x = await engineStart(t);
    setPolicy(x, 'undo_seconds', 30);
    const w = await atWork(x);
    const { action } = await draftSend(x, w.ctx);
    x.approve(action.id);
    const until = x.action(action.id).undoUntil;
    x.e.pauseSwitch.begin();
    assert.equal(x.e.barrier, true);
    assert.throws(() => turn(x, true, 'one', true), /on purpose/);
    assert.deepEqual(stands(x), ['0', false, 0, 0]);
    assert.equal(x.action(action.id).undoUntil, until, 'nothing is held');
    assert.equal(x.run(w.run.id).state, 'running');
    // The same operation again does it, once.
    x.e.pauseSwitch.begin();
    assert.equal(turn(x, true, 'one').repeated, false);
    const ending = x.e.pauseSwitch.after();
    await w.end();
    await ending;
    assert.equal(turn(x, true, 'one').repeated, true);
    await x.e.pauseSwitch.after();
    assert.deepEqual(stands(x), ['1', true, 1, 0]);
    assert.equal(x.action(action.id).undoUntil, undefined);
    assert.equal(x.run(w.run.id).state, 'cancelled');
    // A resume that fails leaves the barrier up.
    assert.throws(() => turn(x, false, 'two', true), /on purpose/);
    assert.deepEqual(stands(x), ['1', true, 1, 0]);
  });
  await t.test('a kill after the commit and before `after`', async (t) => {
    const x = await engineStart(t);
    const w = await atWork(x);
    x.e.pauseSwitch.begin();
    turn(x, true, 'one');
    await x.crash();
    assert.deepEqual(stands(x), ['1', true, 1, 0]);
    assert.equal(x.run(w.run.id).state, 'cancelled');
    // The device asks again: it gets its answer, and `after` finds nothing to end.
    x.e.pauseSwitch.begin();
    assert.equal(turn(x, true, 'one').repeated, true);
    await x.e.pauseSwitch.after();
    assert.deepEqual(stands(x), ['1', true, 1, 0]);

    turn(x, false, 'two');
    await x.crash();
    assert.deepEqual(stands(x), ['0', false, 1, 1]);
    // An old pause that is asked for again stops nothing now.
    const again = await atWork(x);
    x.e.pauseSwitch.begin();
    assert.equal(turn(x, true, 'one').repeated, true);
    const ended = x.e.pauseSwitch.after();
    await x.clock.advance(2000);
    await ended;
    assert.deepEqual(stands(x), ['0', false, 1, 1]);
    assert.equal((await again.end()).state, 'succeeded');
  });
  await t.test('the barrier falls only after the commit of a resume', async (t) => {
    const x = await engineStart(t);
    await pause(x);
    const seen: boolean[] = [];
    x.store.onCommit((events) => {
      if (events.some((e) => e.type === 'system.resumed')) seen.push(x.e.barrier);
    });
    x.tx((tx) => {
      x.e.pauseSwitch.write(tx, false, DEVICE);
      seen.push(x.e.barrier);
    });
    assert.deepEqual(seen, [true, false]);
    // It stands so already: nothing is written.
    x.tx((tx) => x.e.pauseSwitch.write(tx, false, DEVICE));
    assert.deepEqual(stands(x), ['0', false, 1, 1]);
  });
  await t.test('a part of a transaction that is taken back', async (t) => {
    const x = await engineStart(t);
    x.tx((tx) => {
      assert.throws(() =>
        tx.savepoint(() => {
          x.e.pauseSwitch.write(tx, true, DEVICE);
          throw new Error('on purpose');
        }),
      );
    });
    assert.deepEqual(stands(x), ['0', false, 0, 0]);
  });
  await t.test('`begin`, and then nobody writes', async (t) => {
    const x = await engineStart(t);
    x.e.pauseSwitch.begin();
    const run = x.say(x.thread(), 'Hello');
    await rest();
    assert.equal(x.run(run).state, 'queued');
    await x.clock.advance(10_000);
    assert.equal(x.e.barrier, false);
    assert.equal(x.run(run).state, 'succeeded');
  });
  await t.test('two at once, and an effect of the engine that hangs', async (t) => {
    const x = await engineStart(t);
    setPolicy(x, 'undo_seconds', 0);
    const w = await atWork(x);
    const { action } = await draftSend(x, w.ctx);
    x.service.gate = new Promise(() => undefined);
    x.approve(action.id);
    x.e.signals.decided(action.id);
    await x.clock.advance(10);
    await until('it is out', () => x.service.done.length === 1);
    const both = Promise.all([x.e.pause(DEVICE), x.e.pause(DEVICE)]);
    await x.clock.advance(2000);
    await both;
    assert.equal(x.state(action.id), 'unconfirmed');
    assert.deepEqual(stands(x), ['1', true, 1, 0]);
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
        (await w.end({ state: 'needs_owner', needs: 'question', ref: CARD, until })).state,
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
          deviceId: DEVICE,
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
