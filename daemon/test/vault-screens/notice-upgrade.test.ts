import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { VaultChip } from '@xinu/proto';
import { putNotice } from '../../src/engine/health.ts';
import { shippedMigrations } from '../../src/store/migrate.ts';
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
      tx.putMessage({
        ...{ id: source, threadId, role: 'bot', source: 'bot', origin: 'agent' },
        blocks: typed(title),
      });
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
  return { shared, own, survivor, notice, upgrade };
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
