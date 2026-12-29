import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { shownTo } from '../../src/memory/purge/shown.ts';
import { digests } from '../../src/memory/tombstones.ts';
import { orderKey } from '../../src/policy/standing-purge.ts';
import { orderedOn } from '../../src/policy/standing-order.ts';
import { triesModule } from '../../src/tries/module.ts';
import { unlockModule } from '../../src/unlock/module.ts';
import { NOT_ME, cardOf, isOut, letIn, withThread } from '../support/newcomers.ts';
import { isMine } from '../support/open-app.ts';

// R-707, R-708: a phone that is replaced or lost leaves what the owner ordered on it at work, and one line says so.

async function lab(t: TestContext, o: { isPrivate?: true; isStranger?: true } = {}) {
  const p = await withThread(t, { modules: [triesModule(), unlockModule()] });
  const { g } = p;
  const mac = await p.add('mac');
  isMine({ g }, mac);
  /** On which it was ordered. */
  const device = o.isStranger === true ? await letIn(p, p.phone, 'phone', 'A new phone') : p.phone;
  const thread = g.thread(o.isPrivate === true ? { privateTo: device.id } : {});
  g.host.store.tx((x) => {
    x.prepare(
      `INSERT INTO automations (bot, slug, own_id, file_sha, version, approved_version, approved_digest, enabled, priority,
         provenance, unread_count, failure_count, budget_hits, holds, space, per_run_micro, per_day_micro, origin_thread,
         created_at)
       VALUES ('primary', 'friday', 'own-1', 'x', 1, 1, 'plan-1', 1, 'normal', 'user', 0, 0, 0, '[]', 'work', 0, 0, ?, 0)`,
    ).run([thread]);
    x.prepare(
      `INSERT INTO standing_orders (bot, automation, own_id, digest, tool, operation, account, people, key_id, message_id,
         created_at)
       SELECT 'primary', 'friday', 'own-1', 'plan-1', 'mail', 'send', NULL, '["mira@example.com"]', key_id, '', 0
       FROM approval_keys WHERE device_id = ?`,
    ).run([device.id]);
  });
  const notices = () =>
    g
      .rows("SELECT body, state FROM cards WHERE json_extract(body, '$.code') = 'routines_go_on' ORDER BY id")
      .map((r) => ({
        text: (JSON.parse(String(r['body'])) as JsonObject)['text'] as string,
        state: String(r['state']),
      }));
  return { ...p, mac, device, notices, left: () => g.host.store.readTx((r) => orderedOn(r, device.id)) };
}

test('unlock.routines: a phone goes, its routines go on, and one line says so without a question', async (t) => {
  const { mac, phone, notices, left } = await lab(t);
  await mac.change('POST', `/devices/${phone.id}/revoke`);
  assert.deepEqual(left(), [{ bot: 'primary', automation: 'friday' }]);
  assert.deepEqual(notices(), [
    {
      text: 'One routine that you ordered on “A phone” will go on as before. Open your routines to look at it or to stop it.',
      state: 'open',
    },
  ]);
});

test('unlock.routines: the name on the notice stays inside its quotes', async (t) => {
  const { mac, phone, notices, g } = await lab(t);
  g.host.store.tx((x) =>
    x.prepare('UPDATE devices SET name = ? WHERE id = ?').run(['A” phone. New', phone.id]),
  );
  await mac.change('POST', `/devices/${phone.id}/revoke`);
  assert.match(notices()[0]?.text ?? '', /“A' phone New”/);
});

test('unlock.routines: what a device ordered that was never the owner’s ends with it, and no line says that it goes on', async (t) => {
  const x = await lab(t, { isStranger: true });
  assert.equal(x.left().length, 1);
  await x.phone.answer(cardOf(x, x.device), NOT_ME);
  await isOut(x.device);
  assert.deepEqual(x.left(), []);
  assert.deepEqual(x.notices(), []);
});

test('unlock.routines: a private routine is told to nobody else', async (t) => {
  const { mac, phone, notices, g } = await lab(t, { isPrivate: true });
  const { store } = g.host;
  const shown = (deviceId: string) =>
    store.readTx((r) => {
      const row = r.prepare('SELECT * FROM standing_orders').get();
      assert.ok(row);
      const digest = digests(r);
      return shownTo(r, { store, root: g.dir.root, deviceId, now: g.clock.now(), digest })(
        'sto:' + orderKey(row, digest),
      );
    });
  assert.deepEqual([shown(phone.id), shown(mac.id)], [true, false]);
  await mac.change('POST', `/devices/${phone.id}/revoke`);
  assert.deepEqual(notices(), []);
});
