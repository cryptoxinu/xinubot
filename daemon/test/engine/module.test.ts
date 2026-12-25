import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GB, rest } from '../support/engine-start.ts';
import { fakeEngine } from '../support/fake-engine.ts';
import { type FakeStart, fakeStart } from '../support/fake-start.ts';
import { shippedWithHost } from '../support/shipped.ts';
import { DEVICE, NO_LABELS, codeIs, typed } from '../support/temp-store.ts';

const events = (f: FakeStart): string[] =>
  (f.store?.readEvents({ after: 0, limit: 100 }) ?? []).map((e) => e.type);

test('module.reachable', async (t) => {
  const f = fakeStart(t);
  // The list that `main.ts` starts; `fakeStart` brings the store, which is its first line, by itself.
  const [first, ...others] = (await shippedWithHost(f)).entries;
  assert.equal(first?.module.name, 'store');
  const daemon = await f.start(others);
  const { host, store } = f;
  assert.ok(host !== null && store !== null);
  const threadId = 'thr_00000000000000000000000001';
  const { runId } = store.tx((tx) => {
    tx.prepare(
      `INSERT INTO threads (id, bot, space, title, session_no, labels, taint_sources, created_at)
       VALUES (?, 'primary', 'work', 'A thread', 1, ?, '[]', 0)`,
    ).run([threadId, JSON.stringify(NO_LABELS)]);
    return tx.acceptOwnerMessage({ deviceId: DEVICE, clientOpId: 'one', threadId, blocks: typed('Hello') });
  });
  host.port('engine').notify(threadId);
  await rest();
  const run = store.readTx((r) => r.prepare('SELECT state, generation FROM runs WHERE id = ?').get([runId]));
  // The engine took it. The work fails, as no provider is set up here.
  assert.deepEqual({ ...run }, { state: 'failed', generation: 1 });
  assert.equal(await daemon.need('engine'), 'ready');
});

test('module.reachable: what macOS says of its memory reaches every large part', async (t) => {
  const f = fakeStart(t);
  const { helper, entries } = await shippedWithHost(f);
  helper.macMemory = { freeBytes: 20 * GB, pressure: 1, swappedOutBytes: 0 };
  await f.start(entries.slice(1));
  const { host } = f;
  assert.ok(host !== null);
  const pieces = host.port('bigPieces');
  (await pieces.take('browser', { memoryBytes: GB }))();
  helper.macMemory = { ...helper.macMemory, pressure: 4 };
  await assert.rejects(pieces.take('browser', { memoryBytes: GB }), codeIs('host_busy'));
  assert.equal(pieces.level, 'short');
});

test('fake_engine.pause', async (t) => {
  const f = fakeStart(t);
  const e = fakeEngine();
  await f.start([e.module]);
  assert.equal(e.busy.size, 3);
  const paused = e.pause(DEVICE);
  await f.clock.advance(2000);
  await paused;
  assert.deepEqual([e.busy.size, e.paused], [0, true]);
  f.abandon();
  await f.start([e.module]);
  assert.deepEqual([e.busy.size, e.paused], [0, true]);
  await e.resume(DEVICE);
  assert.deepEqual([e.busy.size, e.paused], [0, false]);
  assert.deepEqual(events(f), ['system.paused', 'system.resumed']);
});
