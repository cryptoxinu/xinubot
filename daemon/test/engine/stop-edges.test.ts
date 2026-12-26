import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { Receipt } from '@xinu/proto';
import type { InputEvent } from '../../src/engine/module.ts';
import { Wakes } from '../../src/engine/wakes.ts';
import {
  type AtWork,
  type EngineTest,
  allRuns,
  allowed,
  atWork,
  draftSend,
  engineStart,
  queueRun,
  rest,
  setPolicy,
  until,
} from '../support/engine-start.ts';
import { decision } from '../support/fake-gate.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { fakeModule } from '../support/fake-start.ts';
import { untilStopped } from '../support/scripted-worker.ts';
import { CARD, DEVICE, typed } from '../support/temp-store.ts';

const MINUTE = 60_000;
async function pause(x: EngineTest): Promise<void> {
  const paused = x.e.pause(DEVICE);
  await x.clock.advance(2000);
  await paused;
}
const codes = (x: EngineTest, state = 'open'): unknown[] =>
  x
    .cards('notice')
    .filter((c) => c.state === state)
    .map((c) => c.body['code']);

test('resume.sends_nothing', async (t) => {
  for (const when of ['approved while paused', 'approved before the pause', 'approved before a crash'])
    await t.test(`asked again, its run over, ${when}`, async (t) => {
      const x = await engineStart(t);
      const w = await atWork(x);
      await w.end();
      const a = await x.e.effects.propose(x.draft(w, { decision: decision('ask') }));
      if (when === 'approved while paused') {
        await pause(x);
        x.approve(a.id);
      } else {
        x.e.queue.close();
        x.approve(a.id);
        if (when === 'approved before a crash') await x.crash();
        else {
          await pause(x);
          x.e.queue.begin();
        }
      }
      if (when !== 'approved before a crash') await x.e.resume(DEVICE);
      await x.clock.advance(10 * MINUTE);
      await rest();
      assert.deepEqual([x.state(a.id), x.service.done.length], ['expired', 0]);
      // The owner said yes, so the owner is told that it did not happen.
      const told = x.cards('notice').filter((c) => c.actionId === a.id);
      assert.deepEqual(
        told.map((c) => [c.state, c.body['code']]),
        [['open', 'approval_lapsed']],
      );
      assert.equal(x.action(a.id).stateReason, 'held');
    });
  await t.test('a send from a card stays for "Send now"', async (t) => {
    const x = await engineStart(t);
    const w = await atWork(x);
    const { action } = await draftSend(x, w.ctx);
    await pause(x);
    x.approve(action.id);
    await x.e.resume(DEVICE);
    await x.clock.advance(MINUTE);
    assert.deepEqual([x.state(action.id), x.service.done.length, codes(x)], ['approved', 0, []]);
  });
});

test('stop.later_message', async (t) => {
  const unread = (x: EngineTest): unknown =>
    x.store.readTx((r) =>
      r.prepare("SELECT count(*) AS n FROM messages WHERE role = 'owner' AND run_id IS NULL").get(),
    )?.['n'];
  const textsOf = (x: EngineTest, inputs: InputEvent[]): string[] =>
    inputs.flatMap((i) =>
      i.kind !== 'owner_message'
        ? []
        : x.store
            .readTx((r) => r.prepare('SELECT blocks FROM messages WHERE id = ?').all([i.messageId]))
            .map((m) => (JSON.parse(String(m['blocks'])) as { text: string }[])[0]?.text ?? ''),
    );
  /** The next run reads what waits for it. */
  const next = (x: EngineTest): InputEvent[] => {
    const read: InputEvent[] = [];
    x.worker.usual = (ctx) => {
      ctx.commit((tx) => void read.push(...ctx.takeInputs(tx)));
      return { state: 'succeeded' };
    };
    return read;
  };
  for (const how of ['while the run ends', 'and the worker ends at once', 'and a kill'])
    await t.test(`a new assignment ${how}`, async (t) => {
      const x = await engineStart(t);
      const w = await atWork(x);
      const thread = w.run.threadId;
      const read = next(x);
      x.say(thread, 'And tell Kim');
      if (how === 'and a kill') {
        // The process dies before the cancel, with both messages accepted.
        const accept = (clientOpId: string, text: string, stops?: string): void =>
          void x.tx((tx) =>
            tx.acceptOwnerMessage({
              ...{ deviceId: DEVICE, clientOpId, threadId: thread, blocks: typed(text) },
              ...(stops === undefined ? {} : { stops }),
            }),
          );
        accept('stop', 'Stop', w.run.id);
        accept('new', 'Book a table instead');
        await x.crash();
      } else {
        x.say(thread, 'Stop');
        if (how === 'and the worker ends at once') await w.end();
        x.say(thread, 'Book a table instead');
        await x.clock.advance(2000);
      }
      await rest();
      assert.deepEqual([x.run(w.run.id).state, x.run(w.run.id).stateReason], ['cancelled', 'stop_word']);
      assert.deepEqual(textsOf(x, read), ['Book a table instead']);
      assert.deepEqual(
        allRuns(x)
          .filter((r) => r.id !== w.run.id)
          .map((r) => r.state),
        ['succeeded'],
      );
      assert.equal(unread(x), 0);
    });
  for (const kill of [false, true])
    await t.test(
      `cancelled by a button${kill ? ', and a kill' : ''}: what was not read is answered`,
      async (t) => {
        const x = await engineStart(t);
        const w = await atWork(x);
        const read = next(x);
        x.say(w.run.threadId, 'And tell Kim');
        x.e.cancel(w.run.id, 'owner');
        if (kill) await x.crash();
        await x.clock.advance(2000);
        await rest();
        assert.equal(x.run(w.run.id).state, 'cancelled');
        assert.deepEqual(textsOf(x, read), ['And tell Kim']);
      },
    );
  await t.test('nothing later, nothing starts', async (t) => {
    const x = await engineStart(t);
    const w = await atWork(x);
    x.say(w.run.threadId, 'And tell Kim');
    x.say(w.run.threadId, 'Stop');
    await x.clock.advance(MINUTE);
    assert.deepEqual([allRuns(x).length, unread(x)], [1, 0]);
  });
});

/** A run at work with a child in the state that the test asks for. */
async function family(
  t: TestContext,
  child: 'queued' | 'at work' | 'waiting',
): Promise<{ x: EngineTest; parent: AtWork; childId: string }> {
  const x = await engineStart(t);
  const parent = await atWork(x);
  const thread = x.tx((tx) => x.childThread(tx, parent.run.threadId));
  const make = (): string => queueRun(x, { thread, parent: parent.run.id, source: 'delegate' });
  if (child === 'queued') {
    x.e.queue.close();
    return { x, parent, childId: make() };
  }
  let childId = '';
  const w = await atWork(x, () => (childId = make()));
  if (child === 'waiting')
    await w.end({
      ...{ state: 'needs_owner', needs: 'question', ref: CARD, until: x.clock.now() + 60 * MINUTE },
    });
  return { x, parent, childId };
}

test('stop.whole_tree', async (t) => {
  for (const child of ['queued', 'at work', 'waiting'] as const) {
    await t.test(`a stop word, a kill, a child ${child}`, async (t) => {
      const { x, parent, childId } = await family(t, child);
      x.tx((tx) =>
        tx.acceptOwnerMessage({
          ...{ deviceId: DEVICE, clientOpId: 'stop', threadId: parent.run.threadId, blocks: typed('stop') },
          stops: parent.run.id,
        }),
      );
      const calls = x.worker.seen.length;
      await x.crash();
      await x.clock.advance(MINUTE);
      assert.deepEqual([x.run(parent.run.id).state, x.run(childId).state], ['cancelled', 'cancelled']);
      assert.equal(x.worker.seen.length, calls);
    });
    await t.test(`a pause and a resume, a child ${child}`, async (t) => {
      const { x, parent, childId } = await family(t, child);
      const calls = x.worker.seen.length;
      await pause(x);
      assert.deepEqual([x.run(parent.run.id).state, x.run(childId).state], ['cancelled', 'cancelled']);
      await x.e.resume(DEVICE);
      x.e.queue.begin();
      await x.clock.advance(MINUTE);
      assert.equal(x.run(childId).state, 'cancelled');
      assert.equal(x.worker.seen.length, calls);
    });
    await t.test(`a pause that a kill cuts off, a child ${child}`, async (t) => {
      const { x, parent, childId } = await family(t, child);
      const calls = x.worker.seen.length;
      x.tx((tx) => x.e.pauseSwitch.write(tx, true, DEVICE));
      await x.crash();
      assert.deepEqual([x.run(parent.run.id).state, x.run(childId).state], ['cancelled', 'cancelled']);
      await x.e.resume(DEVICE);
      await x.clock.advance(MINUTE);
      assert.equal(x.worker.seen.length, calls);
    });
  }
  await t.test('a queued run of its own waits for the resume', async (t) => {
    const x = await engineStart(t);
    x.e.queue.close();
    const run = x.say(x.thread(), 'Hello');
    await pause(x);
    assert.equal(x.run(run).state, 'queued');
  });
});

test('pause.unknown_notice', async (t) => {
  for (const what of ["a run's own effect", "the engine's send"])
    for (const restarts of [false, true])
      for (const answer of ['applied', 'unknown'] as const)
        await t.test(`${what}, ${answer}${restarts ? ', with a restart while paused' : ''}`, async (t) => {
          const x = await engineStart(t);
          setPolicy(x, 'undo_seconds', 0);
          x.service.look = () => Promise.resolve(answer);
          x.service.gate = new Promise(() => undefined);
          const w = await atWork(x);
          let id: string;
          if (what === "the engine's send") {
            ({ id } = (await draftSend(x, w.ctx)).action);
            x.approve(id);
          } else {
            ({ id } = await allowed(x, w));
            void x.send(w.ctx, id).catch(() => undefined);
          }
          await until('it is out', () => x.service.done.length === 1);
          const mine = (): unknown[] =>
            x
              .cards('notice')
              .filter((c) => c.actionId === id)
              .map((c) => [c.state, c.body['code']]);

          await pause(x);
          assert.equal(x.state(id), 'unconfirmed');
          assert.deepEqual(mine(), [['open', 'outcome_unchecked']], 'the owner is told at once');
          if (restarts) await x.crash();
          await x.clock.advance(10 * MINUTE);
          assert.deepEqual(mine(), [['open', 'outcome_unchecked']]);

          await x.e.resume(DEVICE);
          await x.clock.advance(31_000);
          await rest();
          assert.equal(x.state(id), answer === 'applied' ? 'confirmed' : 'unconfirmed');
          // The run is over by now. A send of the engine's own shows on its card how it ended.
          const told = what === "a run's own effect" ? [['open', 'outcome_done']] : [];
          assert.deepEqual(
            mine(),
            answer === 'applied'
              ? [['resolved', 'outcome_unchecked'], ...told]
              : [['open', 'outcome_unknown']],
          );
          assert.equal(x.service.done.length, 1);
        });
  await t.test('killed in the pause, before anybody marked it', async (t) => {
    const x = await engineStart(t);
    x.service.gate = new Promise(() => undefined);
    const w = await atWork(x);
    const a = await allowed(x, w);
    void x.send(w.ctx, a.id).catch(() => undefined);
    await until('it is out', () => x.service.done.length === 1);
    x.tx((tx) => x.e.pauseSwitch.write(tx, true, DEVICE));
    await x.crash();
    assert.deepEqual([x.state(a.id), codes(x)], ['unconfirmed', ['outcome_unchecked']]);
    await x.e.resume(DEVICE);
    await rest();
    assert.deepEqual(
      [x.state(a.id), codes(x), codes(x, 'resolved')],
      ['confirmed', ['outcome_done'], ['outcome_unchecked']],
    );
  });
  await t.test('what was being looked up when the pause came', async (t) => {
    const x = await engineStart(t);
    x.service.look = () => Promise.resolve('unknown');
    x.service.mode = 'lose';
    const w = await atWork(x);
    const a = await allowed(x, w);
    void x.send(w.ctx, a.id).catch(() => undefined);
    await until('the result is lost', () => x.state(a.id) === 'unconfirmed');
    assert.deepEqual(codes(x), []);
    await pause(x);
    assert.deepEqual(codes(x), ['outcome_unchecked']);
  });
  await t.test('a card that the owner has put away', async (t) => {
    const x = await engineStart(t);
    let looks = 0;
    x.service.gate = new Promise(() => undefined);
    const w = await atWork(x);
    const a = await allowed(x, w);
    void x.send(w.ctx, a.id).catch(() => undefined);
    await until('it is out', () => x.service.done.length === 1);
    await pause(x);
    x.service.look = () => {
      looks += 1;
      return Promise.resolve('unknown');
    };
    x.tx((tx) => {
      const id = tx.prepare("SELECT id FROM cards WHERE kind = 'notice'").get()?.['id'];
      tx.updateCard(String(id), { state: 'resolved', resolvedBy: DEVICE });
    });
    await x.e.resume(DEVICE);
    await x.clock.advance(31_000);
    x.say(x.thread(), 'Hello');
    await x.clock.advance(5 * MINUTE);
    assert.equal(looks, 3, 'it is asked for once, and then left alone');
    assert.deepEqual(codes(x, 'resolved'), ['outcome_unknown']);
  });
});

test('start.paused_mark', async (t) => {
  const x = await engineStart(t);
  setPolicy(x, 'undo_seconds', 30);
  const w = await atWork(x);
  const { action } = await draftSend(x, w.ctx);
  x.approve(action.id);
  const waiting = x.say(x.thread(), 'Hello');
  await rest();
  const mark = join(x.dir.root, 'run', 'start-paused');
  assert.equal(x.dir.startPaused, mark);
  writeFileSync(mark, '', { mode: 0o600 });
  const calls = x.worker.seen.length;
  await x.crash();
  assert.deepEqual([x.e.barrier, existsSync(mark)], [true, false]);
  assert.equal(x.worker.seen.length, calls, 'nothing starts');
  assert.deepEqual([x.run(w.run.id).state, x.run(w.run.id).stateReason], ['cancelled', 'pause']);
  assert.deepEqual([x.state(action.id), x.action(action.id).undoUntil], ['approved', undefined]);
  assert.deepEqual(x.events('system.paused'), [{ by: 'host' }]);
  assert.equal(x.run(waiting).state, 'succeeded');
  // The mark is gone, so the next start is as the owner left it.
  await x.e.resume(DEVICE);
  await x.crash();
  assert.equal(x.e.barrier, false);
});

test('stop.signals', async (t) => {
  // An effect that listens, as every one with a request does. `by`: the run, or the engine for the owner's card.
  for (const by of ['run', 'card'] as const)
    for (const answers of [true, false])
      await t.test(`a send of the ${by} that ${answers ? 'ends in time' : 'does not end'}`, async (t) => {
        const x = await engineStart(t);
        setPolicy(x, 'undo_seconds', 0);
        const w = await atWork(x);
        let cutAt: number | null = null;
        let out = false;
        const answer = Promise.withResolvers<Receipt>();
        const listens = (signal: AbortSignal): Promise<Receipt> => {
          signal.addEventListener('abort', () => {
            cutAt = x.clock.now();
            answer.reject(new Error('aborted'));
          });
          out = true;
          return answer.promise;
        };
        let id: string;
        if (by === 'run') {
          id = (await allowed(x, w)).id;
          void w.ctx.effects.dispatch(id, (_, signal) => listens(signal)).catch(() => undefined);
        } else {
          x.service.listens = listens;
          id = (await draftSend(x, w.ctx)).action.id;
          x.approve(id);
        }
        await until('the effect is on its way', () => out);
        x.worker.next.push(untilStopped);
        const other = x.say(x.thread(), 'Hello');
        await rest();
        assert.equal(x.state(id), 'dispatched');

        const from = x.clock.now();
        let over = false;
        const stopped = x.e.stop().then(() => (over = true));
        assert.ok(w.ctx.signal.aborted, 'the worker hears of it at once');
        await x.clock.advance(1999);
        assert.deepEqual([cutAt, over], [null, false], 'what is on its way has two seconds, as in a pause');
        if (answers) answer.resolve({ level: 'submitted', ref: {}, at: x.clock.now() });
        else await x.clock.advance(1);
        await stopped;
        // Its result was written before the end.
        assert.deepEqual([x.state(id), cutAt], answers ? ['confirmed', null] : ['unconfirmed', from + 2000]);
        // Neither run is over: the next start goes on with them.
        assert.deepEqual([x.run(w.run.id).state, x.run(other).state], ['running', 'running']);
        const calls = x.worker.seen.length;
        x.service.listens = null;
        await x.crash();
        assert.equal(x.worker.seen.length, calls + 2);
      });
});

test('wakes.one_throws', async () => {
  const clock = new FakeClock();
  const errors: unknown[] = [];
  const wakes = new Wakes(clock, { error: (event: string, e: unknown) => void errors.push([event, e]) });
  const seen: string[] = [];
  const broken = new Error('on purpose');
  wakes.set('one', clock.now() + 10, () => {
    throw broken;
  });
  wakes.set('two', clock.now() + 10, () => void seen.push('two'));
  wakes.set('three', clock.now() + 20, () => void seen.push('three'));
  await clock.advance(20);
  assert.deepEqual(seen, ['two', 'three']);
  assert.deepEqual(errors, [['engine.wake', broken]]);
});

test('stop.no_new_dispatch: from the signal on nothing begins, however long another part takes to end', async (t) => {
  const x = await engineStart(t, {
    // It ends before the engine, as the gateway does, and a request keeps it.
    more: [fakeModule('slow', { stop: () => new Promise(() => undefined) })],
  });
  const w = await atWork(x);
  const { action } = await draftSend(x, w.ctx);
  x.approve(action.id);
  const other = await atWork(x);
  const own = await allowed(x, other, { by: 'owner' });
  await x.clock.advance((x.action(action.id).undoUntil ?? 0) - x.clock.now() - 400);
  assert.equal(x.state(action.id), 'approved');

  const stopped = x.daemon.stop();
  // Each run hears of it with the engine: one that went on would read that Xinu Bot is paused, and say so.
  assert.deepEqual([w.ctx.signal.aborted, other.ctx.signal.aborted], [true, true]);
  await assert.rejects(x.send(other.ctx, own.id));
  await x.clock.advance(1000);
  await rest();
  assert.deepEqual([x.state(action.id), x.service.done], ['approved', []]);
  await x.clock.advance(9000);
  await stopped;

  await x.start();
  await x.clock.advance(MINUTE);
  await rest();
  // A start sends nothing by itself (rule 32); the owner's word does, and once.
  assert.deepEqual(
    [x.state(action.id), x.action(action.id).undoUntil, x.service.done],
    ['approved', undefined, []],
  );
  x.tx((tx) => x.e.signals.sendNow(tx, action.id));
  await rest();
  assert.deepEqual([x.state(action.id), x.service.done.length], ['confirmed', 1]);
});

test('wakes.clock_set: nothing waits longer than it was to wait, whichever way the time of day is put', async () => {
  const clock = new FakeClock();
  const wakes = new Wakes(clock, { error: () => assert.fail('nothing throws') });
  const seen: string[] = [];
  // What it is for is still to come by the time of day, so it looks again and waits for the rest.
  const day = clock.now() + 24 * 3_600_000;
  const look = (): void => {
    seen.push('looked');
    if (clock.now() < day) wakes.set('day', day, look);
  };
  wakes.set('day', day, look);
  await clock.advance(1000);
  clock.set(-3_600_000);
  await clock.advance(24 * 3_600_000 - 1000);
  assert.deepEqual(seen, ['looked']);
  await clock.advance(3_600_000);
  assert.deepEqual(seen, ['looked', 'looked']);
  assert.equal(clock.waiting, 0);

  seen.length = 0;
  wakes.set('minute', clock.now() + 60_000, () => void seen.push('minute'));
  wakes.set('week', clock.now() + 7 * 24 * 3_600_000, () => void seen.push('week'));
  clock.set(6 * 24 * 3_600_000);
  await clock.advance(60_000);
  assert.deepEqual(seen, ['minute']);
  await clock.advance(24 * 3_600_000);
  assert.deepEqual(seen, ['minute', 'week'], 'a day is left of the week');
});
