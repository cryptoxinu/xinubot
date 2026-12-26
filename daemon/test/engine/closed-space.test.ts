import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerSpaceGate } from '../../src/engine/module.ts';
import { atWork, engineStart, rest } from '../support/engine-start.ts';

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
