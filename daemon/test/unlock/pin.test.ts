import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject, OwnerBody } from '@xinu/proto';
import { newKey } from '@xinu/proto/keys';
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
  settings: (change: JsonObject) => Promise<JsonObject>;
}
async function lab(t: TestContext, pin: string | null = PIN): Promise<Lab> {
  const p = await paired(t, { modules: [triesModule(), unlockModule()] });
  const signed: Lab['signed'] = (device, path, body, more = {}) => {
    const field = path === '/lock/settings' || path === '/lock/device-code' ? 'authority' : 'owner';
    return device.change('POST', path, { [field]: device.own(body) as unknown as JsonObject, ...more });
  };
  const settings: Lab['settings'] = (change) =>
    signed(p.phone, '/lock/settings', {
      ...{
        kind: 'lock',
        isOn: true,
        idleMinutes: 15,
        alsoPin: false,
        passcode: false,
        pausesStanding: false,
      },
      ...change,
    });
  if (pin !== null) await signed(p.phone, '/lock/pin', { kind: 'pin', purpose: 'set' }, { pin });
  return { ...p, signed, settings, app: (d = p.phone) => new OpenApp(d, () => p.g.clock.now()) };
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
  assert.equal(g.rows('SELECT opened_by FROM unlock_sessions')[0]?.['opened_by'], 'pin');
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

test('unlock.pin: wrong ones wait longer and longer, and ten lock the device until another one opens it', async (t) => {
  const { g, app, add, phone, signed } = await lab(t);
  const mac = await add('mac');
  isMine({ g }, mac);
  const a = app();
  await a.open();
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
  assert.deepEqual(states, [...Array<string>(9).fill('wrong_pin'), 'locked']);
  assert.equal((await app().openByPin(PIN))['state'], 'locked');
  assert.equal((await app().open())['state'], 'locked', 'the face does not open it either');
  const tried = g.rows("SELECT sum(count) AS n FROM owner_attempts WHERE kind = 'wrong_pin'");
  assert.equal(tried[0]?.['n'], 10);
  // Each came alone in its hour, so the owner hears of the one that locked the phone.
  const told = g.rows("SELECT body FROM cards WHERE json_extract(body, '$.code') = 'who_tried'");
  assert.equal(told.length, 1);
  assert.match(String(told[0]?.['body']), /A phone typed a wrong PIN in the app\. That device is locked now/);
  // Not by itself, and by the Mac at once.
  const back = { kind: 'let_back' as const, lockedDevice: phone.id };
  const from = (d: ScriptedDevice): Promise<JsonObject> =>
    signed(d, '/lock/let-back', back, { deviceId: phone.id });
  await assert.rejects(from(phone), { code: 'policy_blocked' });
  assert.deepEqual((await mac.call('GET', '/lock'))['lockedDevices'], [{ id: phone.id, name: 'A phone' }]);
  await from(mac);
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

test('unlock.pin: the recovery key of this Xinu Bot opens a locked device, and no other', async (t) => {
  const { g, app, phone } = await lab(t);
  const key = new Uint8Array(32).fill(7);
  const { fingerprint } = await deriveBundle(key);
  const let_back = (recoveryKey: string): Promise<JsonObject> =>
    phone.change('POST', '/lock/let-back', { deviceId: phone.id, recoveryKey });
  g.host.store.tx((x) => x.prepare('UPDATE unlock_devices SET locked_at = 1, wrong_pins = 10').run());
  g.host.store.tx((x) =>
    x
      .prepare(
        'INSERT OR IGNORE INTO unlock_devices (device_id, proves, wrong_pins, locked_at, created_at) VALUES (?, 1, 10, 1, 1)',
      )
      .run([phone.id]),
  );
  await assert.rejects(let_back(writeKey(key)), { code: 'unsupported' });
  const place = JSON.stringify({ label: 'A disk', fingerprint, at: 1 });
  g.host.store.tx((x) =>
    x.prepare("INSERT INTO meta (key, value, created_at) VALUES ('backup_destination', ?, 1)").run([place]),
  );
  await assert.rejects(let_back(writeKey(new Uint8Array(32).fill(8))), { code: 'invalid_argument' });
  await let_back(writeKey(key));
  assert.equal((await app().openByPin(PIN))['state'], 'open');
});

test('unlock.pin: asked beside the face when the owner wants both', async (t) => {
  const { app, phone, settings } = await lab(t);
  await settings({ alsoPin: true });
  await assert.rejects(app().openByPin(PIN), { code: 'needs_approval' });
  const a = app();
  const opened = a.opened();
  const open = (more: JsonObject): Promise<JsonObject> =>
    phone.change('POST', '/lock/unlock', { opened, ...more });
  // The same signature goes on to the PIN, so there is one look at the phone and not two.
  assert.deepEqual(await open({}), { state: 'needs_pin' });
  assert.equal((await open({ pin: '999111' }))['state'], 'wrong_pin');
  // A face alone takes neither away.
  await assert.rejects(settings({}), { code: 'policy_blocked' });
  assert.equal((await open({ pin: PIN }))['state'], 'open');
  await settings({});
  await a.end();
  assert.equal((await app().open())['state'], 'open');
});

test('unlock.pin: setting, changing and ending it needs the present proof', async (t) => {
  const { app, phone, signed, add } = await lab(t, null);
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
});

test('unlock.pin: the code of the device opens only once the owner has said so', async (t) => {
  const { app, phone, signed, settings } = await lab(t, null);
  const code = newKey();
  await signed(phone, '/lock/device-code', { kind: 'unlock_key', pub: code.publicKey });
  const open = (a = app()): Promise<JsonObject> =>
    phone.change('POST', '/lock/unlock', { opened: a.opened({}, code) });
  await assert.rejects(open(), { code: 'policy_blocked' });
  await settings({ passcode: true });
  assert.equal((await open())['state'], 'open');
  // It is good for opening alone.
  const resume = phone.own({ kind: 'resume' }, code) as unknown as JsonObject;
  await assert.rejects(phone.change('POST', '/resume', { authority: resume }), { code: 'bad_signature' });
});
