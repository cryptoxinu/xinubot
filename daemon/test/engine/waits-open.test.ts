import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { InputEvent, RunContext, RunOutcome } from '../../src/engine/module.ts';
import { type AtWork, type EngineTest, atWork, engineStart, rest } from '../support/engine-start.ts';
import { decision } from '../support/fake-gate.ts';
import { at } from '../support/race.ts';
import { CARD, DEVICE, NO_LABELS } from '../support/temp-store.ts';

const DAY = 24 * 60 * 60_000;
const takeover = (until: number | null = null): RunOutcome => ({
  ...{ state: 'needs_owner', needs: 'owner_takeover', ref: 'computer' },
  until,
});
const resumedBy = (x: EngineTest): unknown[] => x.worker.seen.map((c) => c.resumed?.by ?? null);
const handBack = (x: EngineTest, runId: string): void => x.tx((tx) => x.e.signals.handedBack(tx, runId));
/** Every worker from now on reads its inputs and ends. */
function reading(x: EngineTest): InputEvent[] {
  const read: InputEvent[] = [];
  x.worker.usual = (ctx) => {
    ctx.commit((tx) => void read.push(...ctx.takeInputs(tx)));
    return { state: 'succeeded' };
  };
  return read;
}

test('wait.no_end', async (t) => {
  const x = await engineStart(t);
  const w = await atWork(x);
  await w.end({ state: 'needs_owner', needs: 'question', ref: CARD, until: null });
  reading(x);
  await x.clock.jump(400 * DAY);
  assert.deepEqual([x.run(w.run.id).state, x.run(w.run.id).waitUntil], ['needs_owner', undefined]);
  await x.crash();
  await x.clock.jump(DAY);
  assert.equal(x.run(w.run.id).state, 'needs_owner');
  x.say(w.run.threadId, 'At noon');
  await rest();
  assert.deepEqual([resumedBy(x), x.run(w.run.id).state], [[null, 'owner_message'], 'succeeded']);
});

test('wait.owner_takeover', async (t) => {
  const begin = async (t: TestContext): Promise<{ x: EngineTest; w: AtWork; read: InputEvent[] }> => {
    const x = await engineStart(t);
    const w = await atWork(x);
    return { x, w, read: reading(x) };
  };
  await t.test('nothing but the hand-back lets it go on', async (t) => {
    const { x, w, read } = await begin(t);
    const card = x.tx((tx) =>
      tx.putCard({
        ...{ kind: 'notice', threadId: w.run.threadId, runId: w.run.id, createdBy: 'engine' },
        ...{ labels: NO_LABELS, body: { code: 'owner_clicks', text: 'Please press it.', actions: ['ack'] } },
      }),
    );
    const a = await w.ctx.effects.propose(x.draft(w.ctx, { decision: decision('ask') }));
    // Even a worker that names a time gets none.
    await w.end(takeover(x.clock.now() + 1000));
    const waits = async (what: string): Promise<void> => {
      await rest();
      assert.deepEqual([x.run(w.run.id).state, x.worker.seen.length], ['needs_owner', 1], what);
    };
    x.say(w.run.threadId, 'I am nearly there');
    await waits('a message');
    x.tx((tx) => tx.updateCard(card, { state: 'resolved', resolvedBy: DEVICE }));
    await waits('a card');
    x.approve(a.id);
    await waits('an approval');
    await x.clock.jump(3 * DAY);
    await waits('a time');
    await x.crash();
    await waits('a restart');
    handBack(x, w.run.id);
    await rest();
    assert.deepEqual([x.run(w.run.id).state, resumedBy(x)], ['succeeded', [null, 'answer']]);
    // What came meanwhile is read now, and the worker is not told of what is the engine's.
    assert.deepEqual(read.map((i) => i.kind).sort(), ['decision', 'owner_message']);
  });
  for (const when of ['before_wait_commit', 'after_wait_commit', 'long before', 'while the daemon is down'])
    await t.test(`handed back ${when}`, async (t) => {
      const { x, w } = await begin(t);
      if (when === 'long before') handBack(x, w.run.id);
      else if (when !== 'while the daemon is down') at(when, () => handBack(x, w.run.id));
      await w.end(takeover());
      if (when === 'while the daemon is down') {
        x.e.queue.close();
        handBack(x, w.run.id);
        await x.crash();
      }
      await rest();
      assert.deepEqual([x.run(w.run.id).state, resumedBy(x)], ['succeeded', [null, 'answer']]);
    });
  await t.test('an earlier hand-back that the run has passed does not count', async (t) => {
    const { x, w } = await begin(t);
    handBack(x, w.run.id);
    w.ctx.commit((tx) => assert.deepEqual(w.ctx.takeInputs(tx), []));
    await w.end(takeover());
    await rest();
    assert.equal(x.run(w.run.id).state, 'needs_owner');
  });
  for (const how of ['a stop word', 'a cancel'])
    await t.test(`${how} ends it`, async (t) => {
      const { x, w } = await begin(t);
      await w.end(takeover());
      if (how === 'a cancel') x.e.cancel(w.run.id, 'owner');
      else x.say(w.run.threadId, 'Stop');
      await rest();
      assert.deepEqual([x.run(w.run.id).state, x.worker.seen.length], ['cancelled', 1]);
      handBack(x, w.run.id);
      await rest();
      assert.equal(x.worker.seen.length, 1);
    });
});

/** L02's `spokeTo` and L06 learn from this which device a run listens to, so it must be there when the run goes on. */
test('inputs.run_of_a_message', async (t) => {
  const x = await engineStart(t);
  const w = await atWork(x);
  const mine = (ctx: RunContext): string[] =>
    x.store
      .readTx((r) =>
        r
          .prepare(
            `SELECT json_extract(m.blocks, '$[0].text') AS text FROM messages m
             WHERE m.role = 'owner' AND m.device_id = ? AND m.run_id IN
               (SELECT id FROM runs WHERE root_id = (SELECT root_id FROM runs WHERE id = ?)) ORDER BY m.id`,
          )
          .all([DEVICE, ctx.run.id]),
      )
      .map((m) => String(m['text']));
  const first = 'Tell Sam that I am late';
  assert.deepEqual(mine(w.ctx), [first]);
  x.say(w.run.threadId, 'And Kim');
  assert.deepEqual(mine(w.ctx), [first], 'not read yet');
  w.ctx.commit((tx) => void w.ctx.takeInputs(tx));
  assert.deepEqual(mine(w.ctx), [first, 'And Kim']);
  await w.end({ state: 'needs_owner', needs: 'question', ref: CARD, until: null });
  const seen: string[][] = [];
  x.worker.next.push((ctx) => {
    ctx.commit((tx) => void ctx.takeInputs(tx));
    seen.push(mine(ctx));
    return { state: 'succeeded' };
  });
  x.say(w.run.threadId, 'By text');
  await rest();
  assert.deepEqual(seen, [[first, 'And Kim', 'By text']]);
});
