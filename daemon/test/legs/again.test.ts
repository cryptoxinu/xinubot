import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { type AtWork, atWork } from '../support/engine-start.ts';
import { DOLLAR, HOUR, type LegsTest, legsLab } from '../support/legs-lab.ts';

// Long work that a model turned down, and that the owner wants done with another one: it is still the work they ordered,
// with its name, its money and its hour, though the run that takes it up reads no message.

/** The order was turned down in its second leg, and `spent` had gone into it. Another run has it now. */
async function again(
  t: TestContext,
  order: string,
  { spent = 0, later = 1, back = 0 } = {},
): Promise<{ x: LegsTest; first: string; w: AtWork }> {
  const x = await legsLab(t, { stepLimit: 2 });
  const w = await atWork(x, () => x.say(x.thread(), order));
  assert.equal(x.leg(w.ctx), null);
  if (spent > 0) x.spend(w.ctx, spent);
  const { id } = await w.end({ state: 'failed', reason: 'declined' });
  await x.clock.advance(later);
  x.clock.set(-back);
  const next = await atWork(x, () => {
    x.tx((tx) => assert.ok('runId' in x.e.signals.takeUp(tx, id)));
  });
  assert.equal(next.run.rootId, id);
  return { x, first: id, w: next };
}

test('legs.again: an order that is taken up again keeps its name and its hour, and has what is left of its money', async (t) => {
  const order = 'Sort the archive. Take up to 7 dollars and work until six pm.';
  const { x, w } = await again(t, order, { spent: 3 * DOLLAR });
  const { budgetMicro, deadlineAt, untilAt, leg } = x.run(w.run.id);
  const six = Date.UTC(2027, 0, 15, 18);
  assert.deepEqual([budgetMicro, deadlineAt, untilAt, leg], [4 * DOLLAR, six, six, 1]);
  assert.equal(x.leg(w.ctx), null);
  const [line] = x.lines(w.run.id);
  assert.equal(line?.['task'], order.slice(0, 59).trimEnd() + '…');
  assert.equal(line?.['limitMicro'], 4 * DOLLAR);
  assert.doesNotMatch(JSON.stringify(line?.['line']), /left of today/, 'the day has cut nothing');

  // What the owner says to this run itself is for this run.
  x.say(w.run.threadId, 'Take up to 6 dollars.');
  w.ctx.commit((tx) => void w.ctx.takeInputs(tx));
  assert.equal(x.run(w.run.id).budgetMicro, 6 * DOLLAR);
  await w.end();
});

test('legs.again: what the runs before it have spent counts as well when the clock was put back in between', async (t) => {
  const order = 'Sort the archive. Take up to 7 dollars.';
  const { x, first, w } = await again(t, order, { spent: 3 * DOLLAR, back: HOUR });
  assert.ok(w.run.createdAt < x.run(first).createdAt, 'by the time it is the older one');
  assert.equal(x.run(w.run.id).budgetMicro, 4 * DOLLAR);
  await w.end();
});

test('legs.again: nothing is left of money that is spent, and an hour that is over does not end the new work', async (t) => {
  const order = 'Sort the archive. Take up to 2 dollars and work until six pm.';
  const { x, w } = await again(t, order, { spent: 2 * DOLLAR, later: 24 * HOUR });
  const { budgetMicro, deadlineAt, untilAt } = x.run(w.run.id);
  assert.deepEqual([budgetMicro, untilAt], [0, undefined]);
  assert.equal(deadlineAt, x.clock.now() + 8 * HOUR);
  assert.throws(() => x.spend(w.ctx, 1), /refused/);
  await w.end();
});

test('legs.again: words that go into the vault leave the lines of every run that had the order', async (t) => {
  const { x, first, w } = await again(t, 'Tell Sam that I am late');
  assert.equal(x.leg(w.ctx), null);
  await w.end();
  const names = (): unknown[] => [first, w.run.id].flatMap((id) => x.lines(id).map((l) => l['task']));
  assert.ok(
    names().length >= 4 && names().every((n) => n === 'Tell Sam that I am late'),
    JSON.stringify(names()),
  );
  x.tx((tx) => {
    const m = tx.prepare("SELECT id FROM messages WHERE role = 'owner' AND run_id = ?").get([first]);
    tx.rewriteMessage(String(m?.['id']), [{ type: 'text', text: 'Now a note', inputKind: 'typed' }]);
    x.e.signals.reworded(tx, String(m?.['id']));
  });
  assert.ok(
    names().every((n) => n === 'Now a note'),
    JSON.stringify(names()),
  );
});
