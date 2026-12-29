import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject, OwnerBody } from '@xinu/proto';
import { deriveBundle, writeKey } from '../../src/backup/recovery-key.ts';
import { triesModule } from '../../src/tries/module.ts';
import { unlockModule } from '../../src/unlock/module.ts';
import { OpenApp, isMine } from '../support/open-app.ts';
import { type Paired, paired } from '../support/paired.ts';
import type { ScriptedDevice } from '../support/scripted-client.ts';

const MINUTE = 60_000;
const PIN = '748302';

interface Lab extends Paired {
  app: (device?: ScriptedDevice) => OpenApp;
  signed: (
    device: ScriptedDevice,
    path: string,
    body: { kind: OwnerBody['kind'] } & JsonObject,
    more?: JsonObject,
  ) => Promise<JsonObject>;
}
async function lab(t: TestContext, pin: string | null = PIN): Promise<Lab> {
  const p = await paired(t, { modules: [triesModule(), unlockModule()] });
  const signed: Lab['signed'] = (device, path, body, more = {}) => {
    const field = path === '/lock/settings' ? 'authority' : 'owner';
    return device.change('POST', path, { [field]: device.own(body) as unknown as JsonObject, ...more });
  };
  if (pin !== null) await signed(p.phone, '/lock/pin', { kind: 'pin', purpose: 'set' }, { pin });
  return { ...p, signed, app: (d = p.phone) => new OpenApp(d, () => p.g.clock.now()) };
}

test('unlock.pin: six digits or more, never readable, and it opens the app where the face does not', async (t) => {
  const { g, app, phone, signed } = await lab(t);
  for (const pin of [
    '12345',
    '123456',
    '654321',
    '78901234',
    '000000',
    '121212',
    '112233',
    'abcdef',
    '7483 02',
  ])
    await assert.rejects(signed(phone, '/lock/pin', { kind: 'pin', purpose: 'set' }, { pin }), {
      code: 'invalid_argument',
    });
  const a = app();
  assert.equal((await a.openByPin(PIN))['state'], 'open');
  // In no table: neither the PIN nor a digest of the request that somebody could try six digits against.
  const tables = g.rows("SELECT name FROM sqlite_schema WHERE type = 'table'").map((r) => String(r['name']));
  // The store keeps its own to itself: what the search is made of, and no request stands in it.
  const seen = tables.filter((table) => {
    let rows: unknown[];
    try {
      rows = g.rows(`SELECT * FROM "${table}"`);
    } catch {
      return false;
    }
    assert.ok(!JSON.stringify(rows).includes(PIN), table);
    return true;
  });
  for (const table of ['client_ops', 'audit_log', 'events', 'meta', 'owner_pin'])
    assert.ok(seen.includes(table), table);
});

test('unlock.pin: wrong ones wait longer and longer, ten stop the PIN there, and the face never', async (t) => {
  const { g, app, add } = await lab(t);
  // A notice needs a talk to stand in.
  g.thread();
  const states: unknown[] = [];
  for (let i = 1; i <= 10; i++) {
    const said = await app().openByPin('999111');
    states.push(said['state']);
    if (i < 4) assert.equal(said['waitUntil'], undefined);
    if (i === 4) {
      assert.equal(said['waitUntil'], g.clock.now() + 30_000);
      // The right one waits too, so nobody learns that it was right.
      assert.equal((await app().openByPin(PIN))['state'], 'wait');
      // A clock that is set back makes the wait no shorter.
      g.clock.set(-MINUTE);
      assert.equal((await app().openByPin(PIN))['state'], 'wait');
      g.clock.set(MINUTE);
    }
    await g.clock.advance(180 * MINUTE);
  }
  assert.deepEqual(states, [...Array<string>(9).fill('wrong_pin'), 'rests']);
  assert.equal((await app().openByPin(PIN))['state'], 'rests');
  assert.equal((await app().device.call('GET', '/lock'))['pinRests'], true);
  const tried = g.rows("SELECT sum(count) AS n FROM owner_attempts WHERE kind = 'wrong_pin'");
  assert.equal(tried[0]?.['n'], 10);
  // Each came alone in its hour, so the owner hears of the one that stopped the PIN.
  const told = g.rows("SELECT body FROM cards WHERE json_extract(body, '$.code') = 'who_tried'");
  assert.equal(told.length, 1);
  assert.match(
    String(told[0]?.['body']),
    /A phone typed a wrong PIN in the app\. The PIN does not work on that/,
  );
  // It is that device alone.
  const mac = await add('mac');
  isMine({ g }, mac);
  assert.equal((await app(mac).openByPin(PIN))['state'], 'open');
  // The face opens as ever, and with it the PIN works again.
  assert.equal((await app().open())['state'], 'open');
  assert.equal((await app().openByPin(PIN))['state'], 'open');
});

test('unlock.pin: the count outlives a restart, and an app killed before it hears the answer', async (t) => {
  const { g, app } = await lab(t);
  for (let i = 0; i < 4; i++) await app().openByPin('999111');
  await g.restart();
  assert.equal((await app().openByPin(PIN))['state'], 'wait');
  await g.clock.advance(MINUTE);
  assert.equal((await app().openByPin(PIN))['state'], 'open');
  assert.equal(g.rows('SELECT wrong_pins FROM unlock_devices')[0]?.['wrong_pins'], 0);
});

test('unlock.pin: with the recovery key of this Xinu Bot the owner sets a new one, and with no other', async (t) => {
  const { g, app, phone } = await lab(t);
  const key = new Uint8Array(32).fill(7);
  const { fingerprint } = await deriveBundle(key);
  const change = (recoveryKey: string): Promise<JsonObject> =>
    phone.change('POST', '/lock/pin', { pin: '555888', recoveryKey });
  for (let i = 0; i < 10; i++) {
    await app().openByPin('999111');
    await g.clock.advance(180 * MINUTE);
  }
  await assert.rejects(change(writeKey(key)), { code: 'unsupported' });
  const place = JSON.stringify({ label: 'A disk', fingerprint, at: 1 });
  g.host.store.tx((x) =>
    x.prepare("INSERT INTO meta (key, value, created_at) VALUES ('backup_destination', ?, 1)").run([place]),
  );
  await assert.rejects(change(writeKey(new Uint8Array(32).fill(8))), { code: 'invalid_argument' });
  assert.equal((await app().openByPin(PIN))['state'], 'rests');
  assert.deepEqual(await change(writeKey(key)), { state: 'set' });
  assert.equal((await app().openByPin('555888'))['state'], 'open');
});

test('unlock.pin: setting, changing and ending it needs the present proof', async (t) => {
  const { app, phone, signed, add, g } = await lab(t, null);
  const change = (body: JsonObject): Promise<JsonObject> => phone.change('POST', '/lock/pin', body);
  await assert.rejects(change({ pin: PIN }), { code: 'needs_approval' });
  await assert.rejects(change({ pin: PIN, old: '999111' }), { code: 'needs_approval' });
  await signed(phone, '/lock/pin', { kind: 'pin', purpose: 'set' }, { pin: PIN });
  const off = { kind: 'pin' as const, purpose: 'off' };
  await assert.rejects(signed(phone, '/lock/pin', off, { pin: '555888' }), { code: 'approval_mismatch' });
  const mac = await add('mac');
  const stolen = mac.own({ kind: 'pin', purpose: 'set' }) as unknown as JsonObject;
  await assert.rejects(change({ pin: '555888', owner: stolen }), { code: 'bad_signature' });
  assert.equal((await change({ pin: '555888', old: '999111' }))['state'], 'wrong_pin');
  assert.deepEqual(await change({ pin: '555888', old: PIN }), { state: 'set' });
  assert.equal((await app().openByPin(PIN))['state'], 'wrong_pin');
  assert.equal((await app().openByPin('555888'))['state'], 'open');
  assert.deepEqual(await signed(phone, '/lock/pin', off), { state: 'off' });
  await assert.rejects(app().openByPin('555888'), { code: 'needs_approval' });
  // Each device shows the last of these changes, so a stranger with one of them changes nothing in silence.
  const told = g
    .rows("SELECT body, state FROM cards WHERE json_extract(body, '$.code') = 'lock_changed' ORDER BY rowid")
    .map((r) => `${String(r['state'])} ${(JSON.parse(String(r['body'])) as { text: string }).text}`);
  assert.equal(told.length, 3);
  assert.match(told[0] ?? '', /^resolved A new PIN/);
  assert.match(told[2] ?? '', /^open The PIN for your apps was taken away on “.*If that was not you/);
});
