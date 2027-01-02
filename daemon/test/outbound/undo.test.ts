import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rest } from '../support/engine-start.ts';
import { type OutboundTest, OTHER, UNDO_MS, codeOf, outboundStart } from '../support/outbound-start.ts';
import { DEVICE } from '../support/temp-store.ts';

test('outbound.undo: inside the time, from either device, nothing goes and the draft is there again', async (t) => {
  const x = await outboundStart(t);
  for (const [after, device] of [
    [0, OTHER],
    [UNDO_MS - 100, undefined],
  ] as const) {
    const d = await x.text();
    const p = await x.prepare(d);
    x.sign(p);
    if (after > 0) await x.wait(after);
    await x.tap(d, { action: 'undo', actionId: p.actionId }, device);
    assert.deepEqual(x.states(d, p.actionId), ['open', 'superseded', 'open']);
    const { actionId, undoUntil, notSent } = x.card(d).body;
    assert.deepEqual([actionId, undoUntil, notSent], [undefined, undefined, undefined]);
    await x.wait(UNDO_MS);
    assert.deepEqual(x.service.texts(), []);
    assert.equal(await codeOf(x.tap(d, { action: 'undo', actionId: p.actionId })), 'conflict');
  }
});

test('outbound.undo: after the time it is too late, and the card of an earlier send does nothing', async (t) => {
  const x = await outboundStart(t);
  const d = await x.text();
  const old = await x.prepare(d);
  const p = await x.prepare(d);
  x.sign(p);
  for (const action of ['undo', 'send_now', 'check_again'])
    assert.equal(await codeOf(x.tap(d, { action, actionId: old.actionId })), 'conflict', action);
  assert.equal(x.states(d)[1], 'approved');
  let release = (): void => undefined;
  x.service.gate = new Promise((resolve) => (release = resolve));
  await x.wait(UNDO_MS + 100);
  assert.equal(x.states(d)[0], 'sending');
  assert.equal(await codeOf(x.tap(d, { action: 'undo', actionId: p.actionId })), 'conflict');
  assert.equal(await codeOf(x.tap(d, { action: 'discard', rev: 1 })), 'conflict');
  assert.equal(await codeOf(x.prepare(d)), 'conflict');
  release();
  await rest();
  assert.equal(x.states(d)[0], 'sent');
});

test('outbound.edit_after_prepare: an edit takes back the send that waited, and the old signature sends nothing', async (t) => {
  const x = await outboundStart(t);
  for (const isSigned of [false, true]) {
    const d = await x.text();
    const p = await x.prepare(d);
    if (isSigned) x.sign(p);
    await x.tap(d, { action: 'edit', rev: 1, text: 'Other words.' });
    assert.deepEqual(x.states(d, p.actionId), ['open', 'superseded', 'open']);
    assert.equal(x.card(d).body.notSent, undefined);
    if (!isSigned) assert.throws(() => x.sign(p));
    await x.wait(UNDO_MS);
    // A discard does the same, also of one that waits.
    const q = await x.prepare(d);
    x.sign(q);
    await x.tap(d, { action: 'discard', rev: 2 });
    assert.deepEqual(x.states(d, q.actionId), ['discarded', 'superseded', 'resolved']);
    await x.wait(UNDO_MS);
  }
  assert.deepEqual(x.service.texts(), []);
});

test('outbound.file_after_prepare: a file that is put along takes back the send that was approved without it', async (t) => {
  const x = await outboundStart(t);
  const d = await x.mail();
  const p = await x.prepare(d);
  x.sign(p);
  const { id: draftId, space, threadId } = d;
  const drafts = x.port('drafts');
  const { rev } = x.now(d);
  const file = { name: 'plan.txt', sha256: 'a'.repeat(64), size: 4 };
  const after = x.tx((tx) => {
    const { audience } = drafts.boundTo(tx, { draftId, rev, space, threadId });
    return drafts.attach(tx, { draftId, rev, audience }, file, drafts.labelsOf(tx, d));
  });
  assert.equal(after.rev, rev + 1);
  assert.deepEqual(x.states(d, p.actionId), ['open', 'superseded', 'open']);
  const { state, actionId, undoUntil, notSent, target } = x.card(d).body;
  assert.deepEqual([state, actionId, undoUntil, notSent], ['open', undefined, undefined, undefined]);
  assert.deepEqual((target as unknown as { attachments: unknown }).attachments, [file]);
  await x.wait(UNDO_MS + 100);
  assert.deepEqual(x.service.texts(), []);
});

async function held(x: OutboundTest, how: 'kill' | 'pause') {
  const d = await x.text();
  const p = await x.prepare(d);
  x.sign(p);
  await x.wait(5_000);
  if (how === 'kill') await x.crash();
  else {
    await x.e.pause(DEVICE);
    assert.equal(await codeOf(x.tap(d, { action: 'send_now', actionId: p.actionId })), 'paused');
    await x.e.resume(DEVICE);
  }
  await x.wait(60_000);
  assert.deepEqual([x.service.texts(), x.states(d)], [[], ['prepared', 'approved', 'open']]);
  return { d, p };
}
for (const how of ['kill', 'pause'] as const)
  test(`outbound.send_now: after a ${how} inside the time it waits, and goes once when the owner says so`, async (t) => {
    const x = await outboundStart(t);
    const { d, p } = await held(x, how);
    assert.equal(x.card(d).body.held, true);
    await x.tap(d, { action: 'send_now', actionId: p.actionId });
    await rest();
    assert.deepEqual(x.service.texts(), [x.shown(d)]);
    assert.equal(await codeOf(x.tap(d, { action: 'send_now', actionId: p.actionId })), 'conflict');
    assert.equal(x.service.done.length, 1);
  });

test('outbound.send_now: a tap that could not be kept sends nothing, and the next one does', async (t) => {
  const x = await outboundStart(t);
  const { d, p } = await held(x, 'kill');
  const cut = (): void =>
    x.tx((tx) => {
      x.port('signals').sendNow(tx, p.actionId);
      throw new Error('the answer could not be kept');
    });
  assert.throws(cut, /could not be kept/);
  await rest();
  assert.deepEqual([x.service.texts(), x.states(d)], [[], ['prepared', 'approved', 'open']]);
  assert.equal(x.card(d).body.held, true);
  await x.tap(d, { action: 'send_now', actionId: p.actionId });
  await rest();
  assert.deepEqual(x.service.texts(), [x.shown(d)]);
});

test('outbound.send_now: one that waited past its hour goes no more, and the card says so', async (t) => {
  const x = await outboundStart(t);
  const { d, p } = await held(x, 'kill');
  await x.wait(60 * 60_000);
  await rest();
  assert.equal(await codeOf(x.tap(d, { action: 'send_now', actionId: p.actionId })), 'conflict');
  assert.deepEqual(x.states(d, p.actionId), ['open', 'expired', 'open']);
  assert.match(x.card(d).body.notSent ?? '', /waited too long/);
  assert.deepEqual(x.service.texts(), []);
});
