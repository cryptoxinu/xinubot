import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerEffect } from '../../src/engine/module.ts';
import { type EngineTest, allowed, atWork, engineStart, rest, until } from '../support/engine-start.ts';
import { codeIs } from '../support/temp-store.ts';

/** An action whose result was lost, with its run still waiting for the look-ups. */
async function lost(
  x: EngineTest,
  operation = 'send',
): Promise<{ id: string; w: Awaited<ReturnType<typeof atWork>> }> {
  const w = await atWork(x);
  const a = await allowed(x, w, { operation });
  x.service.mode = 'lose';
  void x.send(w.ctx, a.id).catch(() => undefined);
  await until('the result is lost', () => x.state(a.id) !== 'approved' && x.state(a.id) !== 'dispatched');
  await rest();
  return { id: a.id, w };
}

test('reconcile.table', async (t) => {
  await t.test('applied', async (t) => {
    const x = await engineStart(t);
    const { id, w } = await lost(x);
    assert.deepEqual([x.state(id), x.action(id).receiptLevel], ['confirmed', 'read_back']);
    assert.equal((await w.end()).state, 'succeeded');
    assert.deepEqual([x.service.done.length, x.cards('notice').length], [1, 0]);
    assert.deepEqual(
      x.audit.entries.map((e) => e.kind),
      ['dispatch', 'receipt', 'receipt'],
    );
  });
  await t.test('not applied', async (t) => {
    const x = await engineStart(t);
    x.service.look = () => Promise.resolve('not_applied');
    const { id, w } = await lost(x);
    assert.equal(x.state(id), 'failed');
    assert.equal((await w.end()).state, 'succeeded');
    assert.equal(x.cards('notice').length, 0);
  });
  for (const what of ['unknown', 'a look-up that throws', 'a look-up that hangs'])
    await t.test(what, async (t) => {
      const x = await engineStart(t);
      let looks = 0;
      const answers = {
        unknown: () => Promise.resolve('unknown' as const),
        'a look-up that throws': () => Promise.reject(new Error('down')),
        'a look-up that hangs': () => new Promise<never>(() => undefined),
      };
      const answer = answers[what as keyof typeof answers];
      x.service.look = () => {
        looks += 1;
        return answer();
      };
      const { id, w } = await lost(x);
      assert.equal(looks, 1);
      if (what === 'a look-up that hangs') await x.clock.advance(60_000);
      else {
        await x.clock.advance(5000);
        assert.equal(looks, 2);
        await x.clock.advance(24_999);
        assert.equal(looks, 2);
        assert.equal(x.cards('notice').length, 0);
        await x.clock.advance(1);
      }
      assert.equal(looks, 3);
      assert.equal(x.state(id), 'unconfirmed');
      assert.equal((await w.end()).state, 'outcome_unknown');
      const cards = x.cards('notice');
      assert.deepEqual(
        cards.map((c) => [c.actionId, c.state, c.body['code']]),
        [[id, 'open', 'outcome_unknown']],
      );

      // "Check again", twice at once: one look-up, and the card goes when the answer is there.
      x.service.look = () => {
        looks += 1;
        return Promise.resolve('applied');
      };
      const both = await Promise.all([x.e.effects.reconcile(id), x.e.effects.reconcile(id)]);
      assert.deepEqual([both.map((a) => a.state), looks], [['confirmed', 'confirmed'], 4]);
      assert.equal(x.cards('notice')[0]?.state, 'resolved');
      assert.equal(x.run(w.run.id).state, 'outcome_unknown');
      await x.crash();
      await x.clock.advance(60_000);
      assert.deepEqual([x.service.done.length, looks], [1, 4]);
    });
  await t.test('no look-up at all', async (t) => {
    const x = await engineStart(t, {
      wire: () => registerEffect({ tool: 'blind', operation: 'do', timeoutMs: 1000, by: 'run' }),
    });
    const w = await atWork(x);
    const a = await allowed(x, w, { tool: 'blind', operation: 'do', target: { path: '/x' }, binding: 0 });
    const calls: string[] = [];
    const sent = w.ctx.effects.dispatch(a.id, (key) => {
      calls.push(key);
      return new Promise(() => undefined);
    });
    await rest();
    await x.clock.advance(1000);
    assert.equal((await sent).state, 'unconfirmed');
    await w.end();
    assert.deepEqual([x.cards('notice').length, calls], [1, [a.id]]);
    assert.equal((await x.e.effects.reconcile(a.id)).state, 'unconfirmed');
  });
});

test('reconcile.unseen: a receipt that says that nobody has seen the result is no end, and is looked up', async (t) => {
  for (const [found, state, ended] of [
    ['applied', 'confirmed', 'succeeded'],
    ['unknown', 'unconfirmed', 'outcome_unknown'],
  ] as const) {
    const x = await engineStart(t);
    x.service.look = () => Promise.resolve(found);
    const w = await atWork(x);
    const a = await allowed(x, w);
    let calls = 0;
    const sent = w.ctx.effects.dispatch(a.id, () => {
      calls += 1;
      return Promise.resolve({ level: 'submitted', ref: { unseen: true }, at: x.clock.now() });
    });
    await until('it has its receipt', () => !['approved', 'dispatched'].includes(x.state(a.id)));
    await rest();
    for (const ms of [5_000, 25_000]) await x.clock.advance(ms);
    assert.equal((await sent).state, state);
    assert.equal((await w.end()).state, ended);
    assert.equal(x.cards('notice').length, found === 'unknown' ? 1 : 0);
    await x.crash();
    await x.clock.advance(60_000);
    assert.deepEqual([x.state(a.id), calls], [state, 1], 'and it never goes out again');
  }
});

test('reconcile.late: what may still come is looked at once more, also after a stop or a pause in between', async (t) => {
  for (const between of ['nothing', 'a stop', 'a pause'])
    await t.test(between, async (t) => {
      const last = { at: 0, looks: 0 };
      const x: EngineTest = await engineStart(t, {
        wire: () =>
          registerEffect({
            ...{ tool: 'slow', operation: 'do', timeoutMs: 1000, by: 'run', comesLate: true },
            lookup: () => {
              last.looks += 1;
              const isOver = x.clock.now() >= last.at;
              return Promise.resolve(isOver ? 'not_applied' : { state: 'not_yet', until: last.at });
            },
          }),
      });
      last.at = x.clock.now() + 600_000;
      const w = await atWork(x);
      const a = await allowed(x, w, { tool: 'slow', operation: 'do', target: { path: '/x' }, binding: 0 });
      const sent = w.ctx.effects.dispatch(a.id, () => new Promise(() => undefined));
      await rest();
      for (const ms of [1000, 5000, 25_000]) await x.clock.advance(ms);
      assert.equal((await sent).state, 'unconfirmed');
      await w.end();
      const cards = (): unknown[] => x.cards('notice').map((c) => [c.body['code'], c.state]);
      assert.deepEqual([last.looks, cards()], [3, [['outcome_unknown', 'open']]]);
      if (between === 'a stop') await x.crash();
      if (between === 'a pause') {
        await x.e.pause('owner');
        await x.clock.advance(700_000);
        assert.equal(x.state(a.id), 'unconfirmed', 'nothing is looked up while everything stands still');
        await x.e.resume('owner');
      }
      await rest();
      await x.clock.advance(600_000);
      await rest();
      // The run is over, so the owner hears by a card of its own how it ended.
      assert.equal(x.state(a.id), 'failed');
      assert.deepEqual(cards(), [
        ['outcome_unknown', 'resolved'],
        ['outcome_not_done', 'open'],
      ]);
      const { looks } = last;
      await x.clock.advance(3_600_000);
      assert.equal(last.looks, looks);
    });
});

test('reconcile.late: what shows itself after days is found, also when nobody answers at the moment that counts', async (t) => {
  const state = { shows: false, isDown: false, looks: 0, last: 0 };
  const x: EngineTest = await engineStart(t, {
    wire: () =>
      registerEffect({
        ...{ tool: 'slow', operation: 'do', timeoutMs: 1000, by: 'run', comesLate: true },
        lookup: () => {
          state.looks += 1;
          if (state.isDown) return Promise.reject(new Error('down'));
          if (state.shows) return Promise.resolve('applied');
          return Promise.resolve(
            x.clock.now() < state.last
              ? { state: 'not_yet', until: state.last }
              : { state: 'unsure', text: 'Who knows.', no: 'not_done' },
          );
        },
      }),
  });
  state.last = x.clock.now() + 600_000;
  const w = await atWork(x);
  const a = await allowed(x, w, { tool: 'slow', operation: 'do', target: { path: '/x' }, binding: 0 });
  const sent = w.ctx.effects.dispatch(a.id, () => new Promise(() => undefined));
  await rest();
  for (const ms of [1000, 5000, 25_000]) await x.clock.advance(ms);
  assert.equal((await sent).state, 'unconfirmed');
  await w.end();
  const card = () => x.cards('notice').find((c) => c.body['code'] === 'outcome_unknown');
  const go = async (ms: number): Promise<void> => {
    for (let n = 0; n < 20; n += 1) {
      await x.clock.advance(ms / 20);
      await rest();
    }
  };
  // The service is down at the very moment after which nothing should come any more, and is asked again.
  state.isDown = true;
  await go(700_000);
  assert.deepEqual([x.state(a.id), card()?.body['actions']], ['unconfirmed', ['open', 'ack']]);
  state.isDown = false;
  await go(1_500_000);
  assert.deepEqual([card()?.state, card()?.body['text']], ['open', 'Who knows.']);
  assert.deepEqual(card()?.body['actions'], ['look_again', 'not_done']);
  // The pauses grow, so two days cost a handful of looks.
  const { looks } = state;
  await go(2 * 24 * 3_600_000);
  assert.ok(state.looks > looks && state.looks - looks < 15, `${state.looks - looks} looks`);
  assert.equal(x.state(a.id), 'unconfirmed');
  state.shows = true;
  await go(24 * 3_600_000);
  assert.deepEqual([x.state(a.id), card()?.state], ['confirmed', 'resolved']);
  assert.equal(x.cards('notice').at(-1)?.body['code'], 'outcome_done');
});

test('race.lookup_resolve', async (t) => {
  for (const first of ['the owner', 'the look-up'])
    await t.test(`${first} first`, async (t) => {
      const x = await engineStart(t);
      const answer = Promise.withResolvers<'applied'>();
      x.service.look = () => answer.promise;
      const { id, w } = await lost(x);
      const resolve = (): void => x.tx((tx) => x.e.states.resolve(tx, id, 'failed', 'owner'));
      if (first === 'the owner') {
        resolve();
        answer.resolve('applied');
        await rest();
        assert.deepEqual([x.state(id), x.action(id).stateReason], ['failed', 'owner']);
      } else {
        answer.resolve('applied');
        await rest();
        assert.throws(resolve, codeIs('conflict'));
        assert.deepEqual([x.state(id), x.action(id).stateReason], ['confirmed', 'lookup']);
      }
      assert.equal(x.service.done.length, 1);
      await w.end();
    });
});
