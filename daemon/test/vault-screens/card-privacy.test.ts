import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { EventFrame, SyncPage, ThreadEventsPage } from '@xinu/proto';
import { Content } from '../../src/export/gather.ts';
import { type ScriptedDevice, until } from '../support/scripted-client.ts';
import { says, withPaired } from '../support/strangers.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import { vaultOwner } from '../support/vault-owner.ts';

test('daemon.vault_cards: answers and form chips follow the device in history and exports', async (t) => {
  const { d, other, threadId } = await withPaired(t, [says('Kept.'), says('Kept.')]);
  await vaultOwner(d.phone, d.mac.vault).setUp();
  const own = await d.thread();
  d.store.tx((tx) => tx.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([d.phone.id, own]));
  await d.ask(own, 'netflix.com sam@example.com / Trout77!x');
  await d.ask(threadId, 'netflix.com sam@example.com / Salmon88!y');
  const item = String(d.rows("SELECT id FROM vault_items WHERE state = 'pending_same'")[0]?.['id']);
  const answer = 'Before [vault: Juniper] after';
  const answerRanges = [{ kind: 'vault' as const, item, start: 7, end: answer.indexOf(']') + 1 }];
  const saved = { item, kind: 'login' as const, title: 'Spruce', hint: {} };
  const after = d.store.head().seq;
  const ids = d.store.tx((tx) => {
    const row = tx.prepare('SELECT source FROM vault_takes WHERE item_id = ? AND version = 2').get([item]);
    const text = 'Before [vault: Hemlock] after';
    tx.rewriteMessage(String(row?.['source']), [{ type: 'text', text, ranges: answerRanges }]);
    const fields = [{ name: 'password', secret: true }];
    const base = { threadId, labels: NO_LABELS, createdBy: 'bot' as const };
    const question = { prompt: 'Which one?', allowFreeText: true, answer, answerRanges };
    const form = { itemKind: 'login' as const, fields, why: 'To sign in.', saved };
    const q = tx.putCard({ ...base, kind: 'question', body: question });
    const f = tx.putCard({ ...base, kind: 'secret_form', body: form });
    for (const id of [q, f]) {
      tx.prepare(
        `INSERT INTO vault_takes (source, item_id, version, how, said, created_at)
         VALUES (?, ?, 2, 'pending', '', 5)`,
      ).run([id, item]);
      const payload = { chip: saved, version: 2, how: 'pending' as const, cardId: id };
      tx.append({ type: 'vault.saved', threadId, payload, vaultChipThread: own });
    }
    tx.updateCard(q, { body: question });
    tx.updateCard(f, { body: form });
    return [q, f];
  });
  const checkSeen = (events: EventFrame[], owner: boolean) => {
    const seen = events.filter((e) => e.type === 'card.seen').map((e) => e.payload);
    assert.equal(seen.length, ids.length);
    for (const { card, deviceId } of seen) {
      assert.equal(deviceId, d.phone.id);
      assert.ok(ids.includes(card.id));
    }
    const q = seen.find(({ card }) => card.id === ids[0])?.card;
    const f = seen.find(({ card }) => card.id === ids[1])?.card;
    assert.ok(q?.kind === 'question' && f?.kind === 'secret_form');
    assert.equal(q.body.answer, owner ? answer : 'Before [vault: private] after');
    if (owner) assert.deepEqual(f.body.saved, saved);
    else assert.ok(!Object.hasOwn(f.body, 'saved'));
  };
  await other.resume(after);
  for (const id of ids) await d.phone.change('POST', `/cards/${id}/seen`);
  await until(() => other.frames('card.seen').length === ids.length, 'both seen cards');
  checkSeen(other.applied(), false);
  other.drop();
  const read = async (device: ScriptedDevice) => {
    const snapshot = await device.snapshot();
    const history = await device.call('GET', `/threads/${threadId}/events`);
    const replay = await device.call('GET', `/sync?after=${after}&epoch=${device.epoch}`);
    checkSeen((history as unknown as ThreadEventsPage).events, device === d.phone);
    checkSeen((replay as unknown as SyncPage).events, device === d.phone);
    const inbox = await device.call('GET', '/inbox');
    const file = await device.call('GET', `/threads/${threadId}/file`);
    const archive = d.store.readTx((r) =>
      new Content(r, {
        ...{ space: 'personal', device: device.id, blobs: '', git: '', commit: null, works: {} },
      }).items({ id: threadId }),
    );
    return [history, replay, snapshot.cards, inbox['cards'], file['text'], archive].map((x) =>
      JSON.stringify(x),
    );
  };
  const owner = await read(d.phone);
  const guest = await read(other);
  for (const part of owner) assert.ok(part.includes(answer));
  for (const part of owner.slice(0, 4)) assert.ok(part.includes(saved.title));
  for (const part of guest.slice(0, 4)) {
    for (const id of ids) assert.ok(part.includes(id));
  }
  assert.ok(owner.at(-1)?.includes('Hemlock'));
  assert.deepEqual(
    guest.map((s) => s.includes('Hemlock')),
    guest.map(() => false),
  );
  assert.deepEqual(
    guest.map((s) => [s.includes('Juniper'), s.includes('Spruce'), /Before .* after/u.test(s)]),
    guest.map(() => [false, false, true]),
  );
});
