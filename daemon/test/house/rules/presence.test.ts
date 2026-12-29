import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  forgetPresence,
  isSomebodyHome,
  isToldAtAll,
  keepPresenceSmall,
  meansOf,
  readPhones,
  reportsBefore,
  writePresence,
} from '../../../src/house/rules/presence.ts';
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

  // R-485 says "30 days, then nothing", and that is the last word of a phone too. That it said such things is left.
  store.tx((x) => keepPresenceSmall(x, now + 90 * DAY));
  assert.deepEqual(
    store.readTx((r) => r.prepare('SELECT state, at FROM house_presence').all([])).map((x) => ({ ...x })),
    [{ state: 'unknown', at: now + 60 * DAY }],
  );
  assert.equal(store.readTx((r) => readPhones(r, now + 90 * DAY)).get(PHONE), 'unknown');
  assert.equal(isSomebodyHome(store.readTx((r) => readPhones(r, now + 90 * DAY))), null);
});

test('house.presence: a phone that says the same again stays known, with one row a day and no start', (t) => {
  const { store, clock } = tempStore(t);
  store.tx(phone);
  const began = clock.now();
  const says = (at: number) => store.tx((x) => writePresence(x, { device: PHONE, state: 'home', at }, at));
  assert.equal(says(began)?.state, 'home');
  for (let day = 0; day < 50; day += 7)
    for (const hour of [1, 2, 3]) {
      const at = began + day * DAY + hour * HOUR;
      assert.equal(says(at), null);
      store.tx((x) => keepPresenceSmall(x, at));
    }
  assert.equal(store.readTx((r) => readPhones(r, began + 50 * DAY)).get(PHONE), 'home');
  const rows = store.readTx((r) => r.prepare('SELECT * FROM house_presence').all([]));
  assert.equal(rows.length, 5, 'one a week, and nothing older than 30 days');
});

test('house.presence: a first delayed report counts only from receipt after cleanup', (t) => {
  const { store, clock } = tempStore(t);
  const start = clock.now();
  const received = start + 28 * DAY;
  store.tx((x) => {
    phone(x);
    writePresence(x, { device: PHONE, state: 'away', at: start }, received);
    const renewal = received + DAY;
    writePresence(x, { device: PHONE, state: 'home', at: renewal }, renewal);
    keepPresenceSmall(x, start + 31 * DAY);
    keepPresenceSmall(x, start + 32 * DAY);
  });
  const before = (at: number) => store.readTx((r) => reportsBefore(r, at).get(PHONE)?.state);
  assert.equal(before(received), undefined, 'a departure before first contact still counts');
  assert.equal(before(received + 1), 'unknown');
  assert.equal(before(received + DAY + 1), 'home');
});

test('house.presence: a report exactly at the cutoff stays current after cleanup', (t) => {
  const { store, clock } = tempStore(t);
  const start = clock.now();
  const at = start + DAY;
  const now = at + 30 * DAY;
  const report = { device: PHONE, state: 'away', at } as const;
  store.tx((x) => {
    phone(x);
    writePresence(x, { device: PHONE, state: 'home', at: start }, start);
    writePresence(x, report, now - HOUR);
    keepPresenceSmall(x, now);
    keepPresenceSmall(x, now);
  });
  assert.equal(
    store.readTx((r) => readPhones(r, now).get(PHONE)),
    'away',
  );
  assert.equal(
    store.readTx((r) => reportsBefore(r, now).get(PHONE)?.state),
    'away',
  );
  assert.equal(
    store.tx((x) => writePresence(x, report, now)),
    null,
    'a repeat is still a repeat',
  );
});

test('house.presence: a phone that stops telling holds nobody at home and lets nobody leave', (t) => {
  const { store, clock } = tempStore(t);
  store.tx(phone);
  const began = clock.now();
  const says = (state: 'home' | 'away' | 'unknown', at: number) =>
    store.tx((x) => writePresence(x, { device: PHONE, state, at }, at))?.state;
  const known = (at: number) => store.readTx((r) => readPhones(r, at));
  assert.equal(says('home', began), 'home');
  assert.equal(isToldAtAll(known(began)), true);
  const before = known(began + 1);
  assert.equal(says('unknown', began + HOUR), 'unknown');
  assert.equal(isSomebodyHome(known(began + HOUR)), null);
  assert.equal(isToldAtAll(known(began + HOUR)), false);
  assert.deepEqual(meansOf(before, PHONE, 'unknown'), [], 'to stop telling is not to leave');
  // It tells again from somewhere else: nobody saw it go there.
  assert.deepEqual(meansOf(known(began + HOUR), PHONE, 'away'), []);
});

test('ST-313: what a phone has said goes when it is the owner’s no more', (t) => {
  const { store, clock } = tempStore(t);
  const now = clock.now();
  const count = (): number => store.readTx((r) => r.prepare('SELECT * FROM house_presence').all([])).length;
  store.tx((x) => {
    phone(x);
    writePresence(x, { device: PHONE, state: 'home', at: now }, now);
    keepPresenceSmall(x, now);
  });
  assert.equal(count(), 1);
  store.tx((x) => {
    x.prepare("UPDATE devices SET state = 'revoked' WHERE id = ?").run([PHONE]);
    keepPresenceSmall(x, now);
  });
  assert.equal(count(), 0);

  store.tx((x) => {
    writePresence(x, { device: PHONE, state: 'home', at: now }, now);
    forgetPresence(x, PHONE);
  });
  assert.equal(count(), 0);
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
