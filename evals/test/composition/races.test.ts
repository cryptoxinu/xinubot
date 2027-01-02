import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { calls } from '../../src/world/story.ts';
import { type World, newWorld } from '../../src/world/world.ts';

const UNDO_MS = 10_000;
const TEXT = 'Lunch is at noon.';

/** A draft that the owner has just sent, with its undo time running. */
async function sending(t: TestContext): Promise<{ w: World; run: string; action: string }> {
  const w = await newWorld(t, {
    turns: [calls('fixture_mail', { op: 'draft', to: 'sam@known.example', text: TEXT })],
  });
  const run = await w.ask('Write to Sam.');
  await w.runIs(run, 'needs_owner');
  const action = await w.actionOf(run);
  await w.approve(w.phone, action);
  const until = Number((await w.action(action))['undo_until']);
  const left = until - w.clock.now();
  assert.ok(left > 0 && left <= UNDO_MS, `the undo time is ${left}`);
  return { w, run, action };
}
const draft = (w: World) => w.one('SELECT state, action_id FROM drafts');

type Move = 'undo' | 'dispatch' | 'pause';
const ORDERS: Move[][] = [
  ['undo', 'dispatch', 'pause'],
  ['undo', 'pause', 'dispatch'],
  ['dispatch', 'undo', 'pause'],
  ['dispatch', 'pause', 'undo'],
  ['pause', 'undo', 'dispatch'],
  ['pause', 'dispatch', 'undo'],
];
for (const order of ORDERS)
  test(`composition.races: ${order.join(', ')} in one tick`, async (t) => {
    const { w, run, action } = await sending(t);
    const body = String((await w.cardOf(action))['id']);
    const moves: Record<Move, () => Promise<unknown>> = {
      undo: () => w.mac.answer(body, { action: 'undo', actionId: action }),
      dispatch: () => w.later(UNDO_MS),
      pause: () => w.pause(),
    };
    const ended = await Promise.allSettled(order.map((m) => moves[m]()));
    const undone = ended[order.indexOf('undo')]?.status === 'fulfilled';
    assert.equal(ended[order.indexOf('pause')]?.status, 'fulfilled');
    await w.sees('one result', async () => (await w.action(action))['state'] !== 'dispatched');
    await w.passes(60_000);

    const { state, undo_until: undoUntil } = await w.action(action);
    if (undone) {
      assert.equal(state, 'superseded');
      assert.deepEqual({ ...(await draft(w)) }, { state: 'open', action_id: null });
      assert.equal(w.outside.done.length, 0);
    } else if (state === 'confirmed') {
      assert.equal((await draft(w))['state'], 'sent');
      assert.equal(w.outside.done.length, 1);
    } else {
      // The pause was first: the card offers "Send now".
      assert.deepEqual([state, undoUntil], ['approved', null]);
      assert.equal(w.outside.done.length, 0);
    }
    assert.equal((await w.run(run))['state'], 'cancelled');
    await w.resume();
    await w.passes(60_000);
    assert.equal(w.outside.done.length, state === 'confirmed' ? 1 : 0, 'nothing goes out by the resume');
    assert.deepEqual(await w.faults(), []);
  });

test('composition.races: a draft that is edited in its undo time is not sent, and is open with the new words', async (t) => {
  const { w, run, action } = await sending(t);
  await w.onDraft(w.phone, action, 'edit', { text: 'Lunch is at one.' });
  await w.passes(60_000);
  assert.equal((await w.action(action))['state'], 'superseded');
  assert.equal((await draft(w))['state'], 'open');
  assert.equal(w.outside.done.length, 0);
  assert.equal((await w.run(run))['state'], 'needs_owner');
  const { body } = await w.one("SELECT body FROM cards WHERE kind = 'draft'");
  assert.equal((JSON.parse(String(body)) as { text: string }).text, 'Lunch is at one.');
});

test('composition.races: a pause in the undo time leaves the card with "Send now", which sends once', async (t) => {
  const { w, action } = await sending(t);
  await w.pause();
  await w.passes(60_000);
  assert.equal(w.outside.done.length, 0);
  const card = JSON.parse(String((await w.cardOf(action))['body'])) as { held?: boolean };
  assert.equal(card.held, true);
  await w.resume();
  await w.passes(60_000);
  assert.equal(w.outside.done.length, 0);
  const said = await Promise.allSettled([
    w.onDraft(w.phone, action, 'send_now'),
    w.onDraft(w.mac, action, 'send_now'),
  ]);
  assert.ok(said.some((s) => s.status === 'fulfilled'));
  await w.actionIs(action, 'confirmed');
  assert.equal(w.outside.done.length, 1);
  assert.deepEqual(await w.faults(), []);
});
