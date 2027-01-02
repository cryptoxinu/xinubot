import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { registerSpaceGate } from '../../src/engine/module.ts';
import { atWork, engineStart, queueRun, rest } from '../support/engine-start.ts';
import { NO_LABELS } from '../support/temp-store.ts';

test('engine.closed_space: a run waits while its space is closed, and goes on when it opens', async (t) => {
  let isClosed = true;
  const x = await engineStart(t, { wire: () => registerSpaceGate('test', () => isClosed) });
  const thread = x.thread();
  const said = x.say(thread, 'Tell Sam that I am late');
  await rest();
  const states = () =>
    x.store.readTx((r) => r.prepare('SELECT state FROM runs').all()).map((r) => r['state']);
  assert.deepEqual(states(), ['queued'], said);
  isClosed = false;
  const w = await atWork(x, () => x.e.notify(thread));
  assert.equal(w.run.threadId, thread);
  await w.end();
  assert.deepEqual(states(), ['succeeded']);
});

test('engine.message_order: a run is given what the owner wrote in the order it came, also when the clock was put back before a start', async (t) => {
  let isClosed = true;
  const x = await engineStart(t, { wire: () => registerSpaceGate('test', () => isClosed) });
  const thread = x.thread();
  x.say(thread, 'The first');
  x.clock.set(-60 * 60_000);
  await x.crash();
  x.say(thread, 'The second');
  const given: string[] = [];
  x.worker.usual = (ctx) => {
    ctx.commit((tx) => {
      for (const i of ctx.takeInputs(tx)) if (i.kind === 'owner_message') given.push(i.messageId);
    });
    return Promise.resolve({ state: 'succeeded' });
  };
  isClosed = false;
  x.e.notify(thread);
  await rest();
  const said = given.map((id) =>
    x.store.readTx((r) =>
      r.prepare("SELECT blocks ->> '$[0].text' AS said FROM messages WHERE id = ?").get([id]),
    ),
  );
  assert.deepEqual(
    said.map((m) => m?.['said']),
    ['The first', 'The second'],
  );
});

/** Runs of a closed space that a start found at work, and four others that have taken every place meanwhile. */
async function crowded(
  t: TestContext,
  sources: readonly string[],
  sourcesOfOthers: readonly string[] = ['owner', 'owner', 'owner', 'owner'],
) {
  let isClosed = false;
  const x = await engineStart(t, {
    wire: () => registerSpaceGate('test', (space) => isClosed && space === 'work'),
  });
  const before = [];
  for (const source of sources)
    before.push(await atWork(x, () => queueRun(x, { thread: x.thread(), source, attended: true })));
  isClosed = true;
  await x.crash();
  const open = (): string => {
    const id = x.e.newId('thr');
    x.tx((tx) =>
      tx
        .prepare(
          `INSERT INTO threads (id, bot, space, title, session_no, labels, taint_sources, created_at)
           VALUES (?, 'primary', 'personal', 'Open', 1, ?, '[]', ?)`,
        )
        .run([id, JSON.stringify(NO_LABELS), x.clock.now()]),
    );
    return id;
  };
  const others = [];
  for (const source of sourcesOfOthers)
    others.push(
      await atWork(x, () => queueRun(x, { thread: open(), space: 'personal', source, attended: true })),
    );
  const goesOn: string[] = [];
  x.worker.usual = (ctx) => {
    goesOn.push(ctx.run.id);
    return new Promise(() => undefined);
  };
  isClosed = false;
  x.e.queue.pulse();
  await rest();
  return { x, others, goesOn, ids: before.map((w) => w.run.id) };
}

test('engine.recovered_places: a run that a start found at work waits for a place like any other', async (t) => {
  const { x, others, goesOn, ids } = await crowded(t, ['automation', 'owner']);
  assert.deepEqual([x.e.workers.size, goesOn], [4, []]);
  // The answer that the owner waits for goes first, and each place is taken once.
  await others[0]?.end();
  assert.deepEqual([x.e.workers.size, goesOn], [4, [ids[1]]]);
  await others[1]?.end();
  assert.deepEqual([x.e.workers.size, goesOn], [4, [ids[1], ids[0]]]);
});

test('engine.recovered_places: work that nobody waits for leaves the last place to the owner', async (t) => {
  const atWorkMeanwhile = ['owner', 'automation', 'automation', 'automation'];
  const { x, others, goesOn, ids } = await crowded(t, ['automation'], atWorkMeanwhile);
  await others[0]?.end();
  assert.deepEqual([x.e.workers.size, goesOn], [3, []]);
  await others[1]?.end();
  assert.deepEqual([x.e.workers.size, goesOn], [3, ids]);
});

test('engine.recovered_places: one whose time is over when its turn comes does not begin again', async (t) => {
  const { x, others, goesOn, ids } = await crowded(t, ['owner']);
  const at = x.clock.now() - 1;
  x.tx((tx) => tx.prepare('UPDATE runs SET deadline_at = ? WHERE id = ?').run([at, ids[0] ?? '']));
  await others[0]?.end();
  const run = x.run(ids[0] ?? '');
  assert.deepEqual([goesOn, run.state, run.stateReason], [[], 'failed', 'timeout']);
});
