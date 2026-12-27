import assert from 'node:assert/strict';
import { test } from 'node:test';
import { keepPresenceSmall, readPhones, writePresence } from '../../../src/house/rules/presence.ts';
import { tempStore } from '../../support/temp-store.ts';
import { chatHouse } from '../support/chat.ts';
import { prt } from '../support/fake-house.ts';

const DAY = 86_400_000;
const HOUR = 3_600_000;
const PHONE = `dev_${'7'.padStart(26, '0')}`;
type Tx = Parameters<Parameters<ReturnType<typeof tempStore>['store']['tx']>[0]>[0];
const phone = (x: Tx): void =>
  void x
    .prepare(
      `INSERT INTO devices (id, name, kind, host_installed, state, sign_pub, sign_key_id, namespaces, capabilities,
         last_seen_at, created_at) VALUES (?, 'A phone', 'phone', 0, 'enrolled', 'p', 'k', '[]', '[]', 1, 1)
       ON CONFLICT (id) DO NOTHING`,
    )
    .run([PHONE]);

test('ST-313: forty days of coming and going leave thirty, and never a place', (t) => {
  const { store, clock } = tempStore(t);
  store.tx(phone);
  const began = clock.now();
  for (let day = 0; day < 40; day++) {
    store.tx((x) => {
      const at = began + day * DAY;
      writePresence(x, { device: PHONE, state: 'away', at: at + 8 * HOUR }, at + 8 * HOUR);
      writePresence(x, { device: PHONE, state: 'home', at: at + 18 * HOUR }, at + 18 * HOUR);
      keepPresenceSmall(x, at + 20 * HOUR);
    });
  }
  const now = began + 39 * DAY + 20 * HOUR;
  const rows = store.readTx((r) => r.prepare('SELECT * FROM house_presence ORDER BY at').all([]));
  assert.ok(rows.length >= 59 && rows.length <= 61, `${rows.length} rows`);
  assert.ok(rows.every((x) => Number(x['at']) >= now - 30 * DAY));
  assert.deepEqual(Object.keys(rows[0] ?? {}).sort(), ['at', 'created_at', 'device_id', 'id', 'state']);

  // One who stays at home for months is at home still, and since when is gone.
  store.tx((x) => keepPresenceSmall(x, now + 90 * DAY));
  const left = store.readTx((r) => r.prepare('SELECT * FROM house_presence').all([]));
  assert.equal(left.length, 1);
  assert.equal(left[0]?.['at'], now + 60 * DAY);
  assert.equal(store.readTx(readPhones).get(PHONE), 'home');
});

test('ST-313: a bot that he talks to hears that somebody is home now and no time, and one that works alone hears nothing', async (t) => {
  const h = await chatHouse(t, (d) =>
    d.has(1, { name: 'Hall light', kind: 'light', told: { power: 'off' } }),
  );
  const read = async (attended: boolean): Promise<Record<string, unknown>> =>
    (await h.calls('read', {}, { attended })).json;
  assert.equal((await read(true))['home'], undefined, 'no phone has said a word');
  const at = h.clock.now() - 3 * HOUR;
  h.store.tx((x) => {
    phone(x);
    writePresence(x, { device: PHONE, state: 'home', at }, at);
  });
  const said = await read(true);
  assert.equal(said['home'], 'Somebody is home now.');
  assert.equal(JSON.stringify(said).includes(String(at)), false);
  const alone = await read(false);
  assert.equal(alone['home'], undefined);
  assert.doesNotMatch(JSON.stringify(alone), /[Ss]omebody|[Nn]obody/);
  assert.equal(h.part(1)?.id, prt(1));
});
