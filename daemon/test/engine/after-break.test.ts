import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { askToGoOn, lastAtWork, laneAfterBreak } from '../../src/engine/after-break.ts';
import type { Run, RunOutcome } from '../../src/engine/types.ts';
import { type EngineTest, atWork, engineStart, rest } from '../support/engine-start.ts';
import { enrol, newSigner } from '../support/signer.ts';
import { readAndEnd, untilStopped } from '../support/scripted-worker.ts';
import { DEVICE } from '../support/temp-store.ts';

// Which lane a run of the owner's goes on in after a break (R-584). `runtime` is the lane of a plan.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** The engine with a planner that gives each run to a plan. */
const planned = (t: TestContext): Promise<EngineTest> =>
  engineStart(t, {
    wire: (h) =>
      h.provide('planner', {
        plan: () => ({ mode: 'ask', model: 'fake/main', lane: 'runtime', budgetMicro: 1_000_000 }),
      }),
  });
/** The daemon is off for so long, as if its Mac slept. */
async function off(x: EngineTest, ms: number): Promise<void> {
  x.e.stopping = true;
  x.e.queue.close();
  x.e.wakes.close();
  await x.clock.advance(ms);
  await x.crash();
}
const lanes = (x: EngineTest): string[] => x.worker.seen.map((c) => c.run.lane);
const waits = (x: EngineTest, ms: number): RunOutcome => ({
  ...{ state: 'needs_owner', needs: 'question', ref: 'stp_1', until: x.clock.now() + ms },
});

test('after_break.crash: after a short time off the plan goes on, after a long one it does not', async (t) => {
  for (const [ms, lane] of [
    [5 * MINUTE, 'runtime'],
    [3 * HOUR, 'native'],
  ] as const) {
    const x = await planned(t);
    x.worker.usual = untilStopped;
    const w = await atWork(x);
    await off(x, ms);
    assert.deepEqual(lanes(x), ['runtime', lane]);
    assert.equal(x.worker.seen[1]?.run.id, w.run.id, 'the same run');
    // A second crash right after it does not make a short break of a long one.
    await off(x, MINUTE);
    assert.deepEqual(lanes(x), ['runtime', lane, lane]);
  }
});

test('after_break.long_work: however long a run works, a short break stays a short one', async (t) => {
  const x = await planned(t);
  x.worker.usual = untilStopped;
  const w = await atWork(x);
  // One long question to the model, while the lease is renewed.
  w.ctx.beginStep({ kind: 'model' });
  for (let n = 0; n < 25; n++) await x.clock.advance(MINUTE);
  await off(x, 10 * MINUTE);
  assert.deepEqual(lanes(x), ['runtime', 'runtime']);
});

test('after_break.unread: a message that lay unread for hours does not go to a plan', async (t) => {
  for (const [ms, lane] of [
    [MINUTE, 'runtime'],
    [3 * HOUR, 'native'],
  ] as const) {
    const x = await planned(t);
    x.e.stopping = true;
    x.e.queue.close();
    x.say(x.thread(), 'Are you there?');
    await off(x, ms);
    assert.deepEqual(lanes(x), [lane]);
  }
});

test('after_break.unattended: work that nobody attends has no break of the owner, for it has a plan by their leave alone', async (t) => {
  const x = await planned(t);
  const { run } = await atWork(x);
  const lane = (of: Partial<Run>): string =>
    x.store.readTx((r) =>
      laneAfterBreak(r, { ...run, ...of }, { lane: 'runtime', now: x.clock.now() + 3 * HOUR }),
    );
  assert.equal(lane({}), 'native');
  assert.equal(lane({ source: 'automation', attended: false, automation: 'shop' }), 'runtime');
});

test('after_break.wait: only the owner brings a plan back after a long wait', async (t) => {
  await t.test('its time ran out', async (t) => {
    const x = await planned(t);
    const w = await atWork(x);
    await w.end(waits(x, HOUR));
    await x.clock.advance(HOUR + MINUTE);
    assert.deepEqual(lanes(x), ['runtime', 'native']);
  });
  await t.test('its time ran out soon', async (t) => {
    const x = await planned(t);
    const w = await atWork(x);
    await w.end(waits(x, 10 * MINUTE));
    await x.clock.advance(11 * MINUTE);
    assert.deepEqual(lanes(x), ['runtime', 'runtime']);
  });
  await t.test('they wrote', async (t) => {
    const x = await planned(t);
    const w = await atWork(x);
    await w.end(waits(x, 24 * HOUR));
    await x.clock.advance(3 * HOUR);
    x.say(w.run.threadId, 'Go ahead');
    await rest();
    assert.deepEqual(lanes(x), ['runtime', 'runtime']);
  });
});

test('after_break.children: the work of a child is no break, and a long break of the child is one', async (t) => {
  const x = await planned(t);
  const w = await atWork(x);
  const began = x.clock.now();
  const child = x.e.newId('run');
  /** From and to in minutes. */
  const step = (n: number, from: number, to: number, status = 'done'): void =>
    x.tx((tx) => {
      tx.prepare(
        `INSERT INTO steps (id, run_id, n, kind, labels, status, started_at, ended_at, created_at)
         VALUES (?, ?, ?, 'tool', '{}', ?, ?, ?, ?)`,
      ).run([
        ...[x.e.newId('stp'), child, n, status, began + from * MINUTE, began + to * MINUTE],
        began + from * MINUTE,
      ]);
    });
  x.tx((tx) => {
    tx.prepare(
      `INSERT INTO runs (id, root_id, parent_id, thread_id, bot, space, source, mode, attended, state, model, lane,
         budget_micro, spent_micro, generation, link, created_at)
       VALUES (?, ?, ?, ?, 'primary', 'work', 'bot', 'ask', 0, 'running', '', 'native', 0, 0, 0, 'spawn', ?)`,
    ).run([child, w.run.id, w.run.id, x.childThread(tx, w.run.threadId), began]);
  });
  const last = (): number => (x.store.readTx((r) => lastAtWork(r, w.run)) - began) / MINUTE;
  assert.equal(last(), 0);
  step(1, 1, 90);
  step(2, 95, 200);
  assert.equal(last(), 200, 'hours of work without a break');
  step(3, 400, 401);
  assert.equal(last(), 200, 'what came after hours of nothing does not count');
  // Of one that a crash broke off it is known only when it began.
  step(4, 210, 390, 'interrupted');
  assert.equal(last(), 210);
  await w.end();
});

test('after_break.asked: one card asks whether to go on, and the plan goes on only at a yes', async (t) => {
  /** A run that came back after hours, with nothing but a plan to go on with. */
  const asked = async (t: TestContext) => {
    const x = await planned(t);
    x.worker.usual = (ctx) => {
      if (ctx.run.lane === 'runtime') return readAndEnd(ctx);
      let ref = '';
      ctx.commit((tx) => void (ref = askToGoOn(tx, ctx.run, 'at 14:10')));
      return { state: 'needs_owner', needs: 'question', ref, until: null };
    };
    x.e.stopping = true;
    x.e.queue.close();
    const run = x.say(x.thread(), 'Are you there?');
    await off(x, 3 * HOUR);
    const card = (): { id: string; state: string } => {
      const all = x.store.readTx((r) =>
        r.prepare("SELECT id, state FROM cards WHERE kind = 'question'").all(),
      );
      assert.equal(all.length, 1, JSON.stringify(all));
      return { id: String(all[0]?.['id']), state: String(all[0]?.['state']) };
    };
    const says = async (answer: string): Promise<void> => {
      x.tx((tx) =>
        tx.updateCard(card().id, {
          ...{ state: 'resolved', resolvedBy: DEVICE },
          body: { prompt: 'x', options: ['Go on', 'Stop'], allowFreeText: false, answer },
        }),
      );
      x.e.notify(x.run(run).threadId);
      await rest();
    };
    // The message that lay unread is no answer to a card that came after it.
    assert.equal(x.run(run).state, 'needs_owner');
    assert.equal(card().state, 'open');
    return { x, run, card, says };
  };
  await t.test('yes', async (t) => {
    const { x, run, says } = await asked(t);
    await says('Go on');
    assert.equal(x.run(run).state, 'succeeded');
    assert.deepEqual(lanes(x), ['native', 'runtime']);
  });
  await t.test('no', async (t) => {
    const { x, run, says } = await asked(t);
    await says('Stop');
    assert.equal(x.run(run).state, 'cancelled');
    await off(x, HOUR);
    assert.deepEqual(lanes(x), ['native'], 'the old message begins nothing again');
  });
  await t.test('a message', async (t) => {
    const { x, run, card } = await asked(t);
    await x.clock.advance(MINUTE);
    x.say(x.run(run).threadId, 'Yes, and hurry');
    await rest();
    assert.equal(x.run(run).state, 'succeeded');
    assert.equal(card().state, 'superseded');
    assert.deepEqual(lanes(x), ['native', 'runtime']);
  });
  await t.test('a message after the clock was put back', async (t) => {
    const { x, run, card } = await asked(t);
    x.clock.set(-HOUR);
    x.say(x.run(run).threadId, 'Yes, and hurry');
    await rest();
    assert.equal(x.run(run).state, 'succeeded');
    assert.equal(card().state, 'superseded');
    assert.deepEqual(lanes(x), ['native', 'runtime']);
  });
  await t.test('the daemon is off while the card waits', async (t) => {
    const { x, run, card, says } = await asked(t);
    await off(x, 3 * HOUR);
    assert.equal(card().state, 'open');
    await says('Go on');
    assert.equal(x.run(run).state, 'succeeded');
  });
  await t.test('a word on another such card of the run', async (t) => {
    const { x, run, card } = await asked(t);
    const { id } = card();
    const body = { prompt: 'x', options: ['Go on', 'Stop'], allowFreeText: false };
    const answers = async (cardId: string, answer: string): Promise<void> => {
      x.tx((tx) =>
        tx.updateCard(cardId, { ...{ state: 'resolved', resolvedBy: DEVICE }, body: { ...body, answer } }),
      );
      x.e.notify(x.run(run).threadId);
      await rest();
    };
    const other = x.tx((tx) =>
      tx.putCard({
        ...{ kind: 'question', threadId: x.run(run).threadId, runId: run, createdBy: 'engine', body },
        labels: { spaces: [], private: false, untrusted: false, privateSources: [] },
      }),
    );
    await answers(other, 'Stop');
    assert.equal(x.run(run).state, 'needs_owner', 'it is no answer to the card that the run waits for');
    await answers(id, 'Go on');
    assert.equal(x.run(run).state, 'succeeded');
    assert.deepEqual(lanes(x), ['native', 'runtime']);
  });
  await t.test('a yes of a device that is not the owner’s', async (t) => {
    const { x, run } = await asked(t);
    const stranger = newSigner('dev_01JZ0000000000000000000009');
    x.tx((tx) => {
      enrol(tx, stranger, { at: 0 });
      tx.prepare("UPDATE devices SET let_in_by = 'dev_other', vouched_at = NULL WHERE id = ?").run([
        stranger.deviceId,
      ]);
    });
    const [first] = x.store.readTx((r) => r.prepare("SELECT id FROM cards WHERE kind = 'question'").all());
    x.tx((tx) =>
      tx.updateCard(String(first?.['id']), {
        ...{ state: 'resolved', resolvedBy: stranger.deviceId },
        body: { prompt: 'x', options: ['Go on', 'Stop'], allowFreeText: false, answer: 'Go on' },
      }),
    );
    x.e.notify(x.run(run).threadId);
    await rest();
    assert.equal(x.run(run).state, 'needs_owner', 'the owner is asked again');
    assert.deepEqual(lanes(x), ['native', 'native']);
  });
});
