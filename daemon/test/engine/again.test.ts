import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { type TakenUp, intentOf } from '../../src/engine/module.ts';
import { ownWords } from '../../src/house/orders.ts';
import { purgeOwn } from '../../src/store/purge.ts';
import { type EngineTest, allRuns, atWork, engineStart, rest } from '../support/engine-start.ts';

const ORDER = 'Tell Sam that I am late';
const up = (x: EngineTest, id: string): TakenUp => {
  let got: TakenUp = { not: 'gone_on' };
  x.tx((t) => void (got = x.e.signals.takeUp(t, id)));
  return got;
};
/** An order that was turned down, or whose connection broke, and the talk it stands in. */
async function declined(
  t: TestContext,
  reason = 'declined',
): Promise<{ x: EngineTest; thread: string; id: string }> {
  const x = await engineStart(t);
  const thread = x.thread();
  const w = await atWork(x, () => x.say(thread, ORDER));
  const { id } = await w.end({ state: 'failed', reason });
  // No two runs of a talk begin in the same millisecond.
  await x.clock.advance(1);
  return { x, thread, id };
}

test('again.same_order: the new run is for the message of the first, once, and so is one after that', async (t) => {
  const { x, id } = await declined(t);
  const intent = intentOf(id);
  const w = await atWork(x, () => {
    assert.ok('runId' in up(x, id));
    assert.deepEqual(up(x, id), { not: 'gone_on' }, 'it is on its way');
  });
  assert.deepEqual(
    [w.run.rootId, w.run.parentId, w.run.source, w.run.attended],
    [id, undefined, 'owner', true],
  );
  assert.equal(intentOf(w.run.id), intent, 'a send of it is a copy of one that has gone');
  assert.equal(
    x.f.store?.readTx((r) => ownWords(r, w.run.id)),
    ORDER,
  );
  await w.end({ state: 'failed', reason: 'declined' });
  await x.clock.advance(1);
  const third = await atWork(x, () => void up(x, w.run.id));
  assert.equal(third.run.rootId, id);
  assert.equal(intentOf(third.run.id), intent);
  await third.end();
  assert.equal(allRuns(x).length, 3);
});

test('again.gone_on: nothing begins once the talk has gone on, or when there is nothing to take up', async (t) => {
  const cases: Record<string, (x: EngineTest, o: { thread: string; id: string }) => unknown> = {
    'another run has read the talk': async (x, { thread }) => {
      const w = await atWork(x, () => x.say(thread, 'Leave it'));
      await w.end();
    },
    'the owner has written, and nothing has read it': (x, { thread }) => x.say(thread, 'Leave it'),
    'the order was purged': (x, { id }) =>
      x.tx((tx) => {
        const row = tx.prepare("SELECT id FROM messages WHERE run_id = ? AND role = 'owner'").get([id]);
        purgeOwn(tx, 'messages', [String(row?.['id'])], 'tmb_1');
      }),
    'the talk was put away': (x, { thread }) =>
      x.tx((tx) => tx.prepare('UPDATE threads SET archived_at = 1 WHERE id = ?').run([thread])),
    'it ended for another reason': (x, { id }) =>
      x.tx((tx) => tx.prepare("UPDATE runs SET state_reason = 'provider_error' WHERE id = ?").run([id])),
  };
  for (const [name, change] of Object.entries(cases)) {
    const got = await declined(t);
    await change(got.x, got);
    const before = allRuns(got.x).length;
    assert.deepEqual(up(got.x, got.id), { not: 'gone_on' }, name);
    await rest();
    assert.equal(allRuns(got.x).length, before, name);
  }
});

test('again.broke: an order that a model has not answered is taken up like one that was turned down', async (t) => {
  for (const reason of ['connection_broke', 'model_silent']) {
    const { x, id } = await declined(t, reason);
    const w = await atWork(x, () => {
      assert.ok('runId' in up(x, id), reason);
    });
    assert.equal(w.run.rootId, id);
    await w.end();
  }
});

test('again.unknown: a step that may have taken effect keeps the order from being taken up', async (t) => {
  const { x, id } = await declined(t);
  x.tx((tx) => tx.prepare("UPDATE runs SET state = 'outcome_unknown' WHERE id = ?").run([id]));
  assert.deepEqual(up(x, id), { not: 'unknown' });
  assert.equal(allRuns(x).length, 1);
});

test('again.owners: only an order that the owner gave in the talk is taken up, and the others say whose it was', async (t) => {
  const cases = [
    ["automation = 'morning', attended = 0, source = 'schedule'", 'routine'],
    ["source = 'mail'", 'not_owners'],
    ['attended = 0', 'not_owners'],
  ] as const;
  for (const [change, not] of cases) {
    const { x, id } = await declined(t);
    x.tx((tx) => tx.prepare(`UPDATE runs SET ${change} WHERE id = ?`).run([id]));
    assert.deepEqual(up(x, id), { not }, change);
    await rest();
    assert.equal(allRuns(x).length, 1, change);
  }
});
