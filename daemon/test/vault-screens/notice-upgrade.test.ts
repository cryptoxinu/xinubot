import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { EventFrame, SyncPage, ThreadEventsPage, VaultChip } from '@xinu/proto';
import { putNotice } from '../../src/engine/health.ts';
import { mirrorMessage } from '../../src/store/fts.ts';
import { cardRecord, openOf } from '../../src/store/index.ts';
import { shippedMigrations } from '../../src/store/migrate.ts';
import { type ScriptedDevice, until } from '../support/scripted-client.ts';
import { pairAtHost } from '../support/strangers.ts';
import { tempStore, typed } from '../support/temp-store.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

/** Before 0204, Undo could leave both the recorded origin and the reminder on the version put back. */
function beforeUndoRepair(t: TestContext) {
  const old = tempStore(t, { migrations: shippedMigrations().filter((m) => m.version <= 202) });
  const [shared, own] = [old.thread(), old.thread()];
  const owner = old.newId('dev');
  old.store.tx((tx) => tx.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([owner, own]));

  const survivor = (threadId: string, title: string): VaultChip => {
    const [item, source] = [old.newId('itm'), old.newId('msg')];
    old.store.tx((tx) => {
      // Write the row as it stood at 0202, before the message writer also stored proof.
      const { db } = openOf(tx);
      db.prepare(
        `INSERT INTO messages (id, thread_id, role, source, origin, blocks, created_at)
         VALUES (?, ?, 'bot', 'bot', 'agent', ?, 5)`,
      ).run([source, threadId, JSON.stringify(typed(title))]);
      mirrorMessage(db, source, typed(title));
      tx.prepare(
        `INSERT INTO vault_items (id, space, kind, title, places, bots, hint, plain, version, choice, state,
           origin, created_at, updated_at)
         VALUES (?, 'work', 'wifi', ?, '[]', '[]', '{}', '{}', 1, 'ask', 'in_force', 'owner', 5, 5)`,
      ).run([item, title]);
      tx.prepare(
        `INSERT INTO vault_versions (item_id, version, envelope, fields, hint, plain, created_at, source_thread)
         VALUES (?, 1, '{}', '[]', '{}', '{}', 5, ?)`,
      ).run([item, threadId === own ? shared : own]);
      tx.prepare(
        `INSERT INTO vault_takes (source, item_id, version, how, said, created_at)
         VALUES (?, ?, 1, 'new', '', 5)`,
      ).run([source, item]);
    });
    return { item, title, kind: 'wifi', hint: {} };
  };
  const notice = (threadId: string, chips: VaultChip[], code = 'vault_new_value'): string => {
    const id = old.store.tx((tx) =>
      putNotice(tx, { threadId, code, chips, text: 'These were on “Always”.', actions: ['open', 'ack'] }),
    );
    assert.ok(id);
    return id;
  };
  const upgrade = () => {
    old.close();
    return wholeDaemon(t, [], { root: old.dir.root, isNew: true });
  };
  return { old, owner, shared, own, survivor, notice, upgrade };
}

const reminders = (d: WholeDaemon) =>
  d.rows(
    `SELECT id, state, thread_id, body,
       (SELECT max(seq) FROM events WHERE type IN ('card.created', 'card.updated')
        AND payload ->> '$.card.id' = cards.id) AS last_event
     FROM cards WHERE kind = 'notice'
     AND body ->> '$.code' IN ('vault_new_value', 'vault_were_always') ORDER BY rowid`,
  );
const open = (d: WholeDaemon) =>
  reminders(d).flatMap((r) => {
    if (r['state'] !== 'open') return [];
    const { chips } = JSON.parse(String(r['body'])) as { chips: VaultChip[] };
    return [{ thread: r['thread_id'], chips }];
  });

for (const isPrivate of [false, true])
  test(`daemon.vault_notice_upgrade: Undo left a ${isPrivate ? 'private' : 'shared'} value at Ask`, async (t) => {
    const { shared, own, survivor, notice, upgrade } = beforeUndoRepair(t);
    const thread = isPrivate ? own : shared;
    const chip = survivor(thread, 'Cabin');
    notice(isPrivate ? shared : own, [{ ...chip, title: 'Old name' }]);
    const d = await upgrade();
    const list = await d.phone.call('GET', '/vault/items');
    const expected = isPrivate ? undefined : [chip.item];
    assert.deepEqual([list['wereAlways'], list['renewed']], [expected, expected]);
    assert.deepEqual(open(d), [{ thread, chips: [chip] }]);
    const before = reminders(d);
    await d.thread();
    await d.stop();
    const next = await wholeDaemon(t, [], { root: d.root });
    assert.deepEqual(reminders(next), before);
    if (!isPrivate) {
      const id = before.find((r) => r['state'] === 'open')?.['id'];
      await next.phone.answer(String(id), { action: 'ack' });
      await next.stop();
      const again = await wholeDaemon(t, [], { root: d.root });
      assert.deepEqual(open(again), []);
      assert.equal((await again.phone.call('GET', '/vault/items'))['renewed'], undefined);
    }
  });

test('daemon.vault_notice_upgrade: split a restore card and keep its shared item on the same card', async (t) => {
  const { shared, own, survivor, notice, upgrade } = beforeUndoRepair(t);
  const keep = survivor(shared, 'Cabin');
  const move = survivor(own, 'Garden');
  const also = survivor(own, 'Porch');
  const id = notice(shared, [keep, move, also], 'vault_were_always');
  const d = await upgrade();
  const list = await d.phone.call('GET', '/vault/items');
  assert.deepEqual([list['wereAlways'], list['renewed']], [[keep.item], undefined]);
  assert.deepEqual(open(d), [
    { thread: shared, chips: [keep] },
    { thread: own, chips: [move, also] },
  ]);
  assert.equal(reminders(d)[0]?.['id'], id);
  assert.match(String(reminders(d)[0]?.['body']), /This was/);
  assert.equal(
    d.rows("SELECT seq FROM events WHERE type = 'card.updated' AND payload ->> '$.card.id' = ?", id).length,
    1,
  );
});

function versions(events: EventFrame[], id: string) {
  return events.flatMap((e) => {
    if (e.type !== 'card.created' && e.type !== 'card.updated' && e.type !== 'card.seen') return [];
    const { card } = e.payload;
    if (card.id !== id || card.kind !== 'notice') return [];
    return [{ type: e.type, chips: card.body.chips }];
  });
}

test('daemon.vault_notice_upgrade: both readers of an old shared reminder after two starts', async (t) => {
  const { old, owner, shared, own, survivor, notice, upgrade } = beforeUndoRepair(t);
  const keep = survivor(shared, 'Cabin');
  const move = survivor(own, 'Garden');
  const lost = survivor(shared, 'Porch');
  const first = survivor(shared, 'Wharf');
  const after = old.store.head().seq;
  const earlier = { ...keep, title: 'Old name', hint: { user: 'Former label' } };
  const restore = notice(shared, [first, move, earlier, lost], 'vault_were_always');
  const renewal = notice(shared, [move]);
  old.store.tx((tx) => {
    // The source of the last item is gone when the old installation is opened.
    tx.prepare('UPDATE vault_takes SET source = ? WHERE item_id = ?').run([old.newId('msg'), lost.item]);
    for (const id of [restore, renewal]) {
      tx.updateCard(id, {});
      const row = tx.prepare('SELECT * FROM cards WHERE id = ?').get([id]);
      assert.ok(row);
      tx.append({ type: 'card.seen', threadId: shared, payload: { card: cardRecord(row), deviceId: owner } });
    }
  });
  const through = old.store.head().seq;
  const d = await upgrade();
  // Bind the private talk of the old fixture to the phone paired by the daemon.
  d.store.tx((tx) => tx.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([d.phone.id, own]));
  const other = await pairAtHost(d);
  const check = async (device: ScriptedDevice) => {
    const history = await device.call('GET', `/threads/${shared}/events`);
    const replay = await device.call('GET', `/sync?after=${after}&epoch=${device.epoch}`);
    const privateChips = device.id === d.phone.id ? [move] : [];
    for (const page of [history as unknown as ThreadEventsPage, replay as unknown as SyncPage]) {
      const events = page.events.filter((e) => e.seq <= through);
      const types = ['card.created', 'card.updated', 'card.seen'];
      assert.deepEqual(
        versions(events, restore),
        types.map((type) => ({ type, chips: [first, ...privateChips, keep] })),
      );
      assert.deepEqual(
        versions(events, renewal),
        types.map((type) => ({ type, chips: privateChips })),
      );
    }
  };
  await check(other);
  await check(d.phone);
  await d.stop();
  const next = await wholeDaemon(t, [], {
    again: { root: d.root, secrets: Object.fromEntries(d.mac.secrets) },
  });
  for (const { id, sign, approve, epoch, daemonPub } of [d.phone, other])
    await check(Object.assign(next.device('phone'), { id, sign, approve, epoch, daemonPub }));
});

test('daemon.vault_notice_upgrade: live reminders use the reader of each frame', async (t) => {
  const { shared, own, survivor, upgrade } = beforeUndoRepair(t);
  const keep = survivor(shared, 'Cabin');
  const move = survivor(own, 'Garden');
  const first = survivor(shared, 'Wharf');
  const d = await upgrade();
  d.store.tx((tx) => tx.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([d.phone.id, own]));
  const other = await pairAtHost(d);
  const after = d.store.head().seq;
  for (const device of [d.phone, other]) await device.resume(after);
  const id = d.store.tx((tx) => {
    const card = putNotice(tx, {
      threadId: shared,
      code: 'vault_new_value',
      text: 'These were on “Always”.',
      chips: [first, move, keep],
    });
    assert.ok(card);
    tx.updateCard(card, {});
    return card;
  });
  await d.phone.change('POST', `/cards/${id}/seen`);
  const through = d.store.head().seq;
  for (const device of [d.phone, other]) {
    await until(() => device.cursor >= through, 'the seen reminder');
    const chips = device === d.phone ? [first, move, keep] : [first, keep];
    assert.deepEqual(
      versions(device.applied(), id),
      ['card.created', 'card.updated', 'card.seen'].map((type) => ({ type, chips })),
    );
    device.drop();
  }
});
