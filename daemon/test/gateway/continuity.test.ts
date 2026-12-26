import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { newKey } from '@xinu/proto/keys';
import { successorProof } from '@xinu/proto/signing';
import { daemonKeyHash } from '../../src/gateway/identity.ts';
import { NOT_ME, cardOf } from '../support/newcomers.ts';
import { type Paired, paired } from '../support/paired.ts';
import { type Answer, type Refused, type ScriptedDevice, until } from '../support/scripted-client.ts';

const secretOf = (): string => randomBytes(32).toString('base64url');
const give = (d: ScriptedDevice, secret: string): Promise<JsonObject> =>
  d.change('POST', '/devices/continuity', { secret });
const kept = ({ g }: Paired, d: Pick<ScriptedDevice, 'id'>): unknown =>
  g.rows('SELECT continuity FROM devices WHERE id = ?', d.id)[0]?.['continuity'];

/** What a device hears that does not say who it is. */
async function succeeds({ clients }: Paired, nonce: string): Promise<string[]> {
  const stranger = clients.device('phone');
  const { status, body } = await stranger.raw('POST', '/pair/successor', { nonce }, { unsigned: true });
  assert.equal(status, 200, JSON.stringify(body));
  return body['proofs'] as string[];
}
/** What a restore does to the devices that the backup holds: their trust ends, and no ledger line says so. */
const restore = ({ g }: Paired): void => {
  g.host.store.tx((t) => t.prepare("UPDATE devices SET state = 'revoked', revoked_at = 1").run([]));
};
const proofOf = ({ g }: Paired, secret: string, nonce: string): string =>
  successorProof(Buffer.from(secret, 'base64url'), {
    nonce,
    daemonKeyHash: daemonKeyHash(g.host.port('identity')),
  });

test('continuity.once: a device gives its secret one time, and nobody hears it again', async (t) => {
  const p = await paired(t, { ledger: true });
  const secret = secretOf();
  await give(p.phone, secret);
  await give(p.phone, secret);
  await assert.rejects(give(p.phone, secretOf()), { code: 'conflict' });
  assert.equal(kept(p, p.phone), secret);
  await assert.rejects(give(p.phone, 'short'), { code: 'invalid_argument' });

  const told = [
    await p.phone.call('GET', '/devices'),
    await p.phone.snapshot(),
    p.g.rows('SELECT * FROM events'),
  ];
  const logged = p.g.rows('SELECT * FROM audit_log');
  assert.ok(!JSON.stringify([told, logged]).includes(secret));
  assert.ok(!JSON.stringify(p.g.rows('SELECT * FROM client_ops')).includes(secret));
});

test('successor.restored: each device that the restore cut off finds its own proof, and no other', async (t) => {
  const p = await paired(t, { ledger: true });
  const mac = await p.add('mac');
  const silent = await p.add('phone');
  const [ofPhone, ofMac] = [secretOf(), secretOf()];
  await give(p.phone, ofPhone);
  await give(mac, ofMac);
  const nonce = p.phone.nonce();
  assert.deepEqual(await succeeds(p, nonce), [], 'nothing was restored');

  restore(p);
  assert.equal(kept(p, silent), null);
  const proofs = await succeeds(p, nonce);
  assert.deepEqual(proofs, [proofOf(p, ofPhone, nonce), proofOf(p, ofMac, nonce)].toSorted());
  // A proof that somebody heard is worth nothing for another question or another daemon.
  const next = p.phone.nonce();
  assert.ok(!(await succeeds(p, next)).some((x) => proofs.includes(x)));
  const elsewhere = successorProof(Buffer.from(ofPhone, 'base64url'), { nonce, daemonKeyHash: 'another' });
  assert.ok(!proofs.includes(elsewhere));
});

test('successor.ended: a device that the owner ended is no device of a restore', async (t) => {
  const p = await paired(t, { ledger: true });
  const mac = await p.add('mac');
  const secret = secretOf();
  await give(mac, secret);
  const ofPhone = secretOf();
  await give(p.phone, ofPhone);
  await p.phone.change('POST', `/devices/${mac.id}/revoke`);
  assert.equal(kept(p, mac), null);
  // The backup was older than the end of the device: its secret is back, and the ledger still knows.
  p.g.host.store.tx((t2) =>
    t2.prepare('UPDATE devices SET continuity = ? WHERE id = ?').run([secret, mac.id]),
  );
  restore(p);
  const nonce = p.phone.nonce();
  assert.deepEqual(await succeeds(p, nonce), [proofOf(p, ofPhone, nonce)]);
});

test('successor.again: one that has paired again and called needs no proof, and its old secret is gone', async (t) => {
  const p = await paired(t, { ledger: true });
  const mac = await p.add('mac');
  const [ofPhone, ofMac] = [secretOf(), secretOf()];
  await give(p.phone, ofPhone);
  await give(mac, ofMac);
  restore(p);
  p.g.host.store.bumpEpoch('restore', 2);
  p.phone.approve = newKey();
  const former = p.phone.id;
  await p.phone.pair(p.g.host.port('pairing').begin().qr, { rePair: { deviceId: former, epoch: 1 } });
  assert.notEqual(p.phone.id, former);
  assert.equal(kept(p, { id: former }), ofPhone, 'the phone may not know yet that it is paired');
  await p.phone.call('GET', '/devices');
  assert.deepEqual(
    p.g.rows('SELECT id FROM devices WHERE continuity IS NOT NULL').map((d) => d['id']),
    [mac.id],
  );
  const nonce = p.clients.device('phone').nonce();
  assert.deepEqual(await succeeds(p, nonce), [proofOf(p, ofMac, nonce)]);
});

/** The device id that the daemon gave to a claim. */
const claimedId = (claimed: Answer): string => claimed.body['deviceId'] as string;

/** A phone whose Mac was restored, with its secret, and what it scans with. */
async function cutOff(t: TestContext) {
  const p = await paired(t, { ledger: true });
  const secret = secretOf();
  await give(p.phone, secret);
  const former = p.phone.id;
  restore(p);
  p.g.host.store.bumpEpoch('restore', 2);
  p.g.thread();
  const rePair = { deviceId: former, epoch: 1 };
  /** The app makes a new approval key for each scan. */
  const claim = async (d = p.phone): Promise<Answer> => {
    await p.g.clock.advance(1000);
    d.approve = newKey();
    d.daemonPub = p.g.identity.publicKey;
    const { qr } = p.g.host.port('pairing').begin();
    return d.raw('POST', '/pair/complete', d.claim(qr, { rePair }), { unsigned: true });
  };
  const scan = async (): Promise<string> => {
    await p.g.clock.advance(1000);
    p.phone.approve = newKey();
    await p.phone.pair(p.g.host.port('pairing').begin().qr, { rePair });
    return p.phone.id;
  };
  const proves = async (): Promise<boolean> => {
    const nonce = p.phone.nonce();
    return (await succeeds(p, nonce)).includes(proofOf(p, secret, nonce));
  };
  const stateOf = (id: string): unknown =>
    p.g.rows('SELECT state FROM devices WHERE id = ?', id)[0]?.['state'];
  return { p, former, claim, scan, proves, stateOf };
}

test('successor.lost_word: a phone that never heard the last yes scans again, and takes its own place', async (t) => {
  const { p, former, claim, scan, proves, stateOf } = await cutOff(t);
  const first = await scan();
  // The app ended before it could write down that it is paired, or slept through the time it waits.
  await p.g.clock.advance(301_000);
  assert.equal(await proves(), true);
  await p.g.restart();
  const second = await scan();
  assert.deepEqual([stateOf(first), stateOf(second)], ['revoked', 'enrolled']);
  assert.equal(p.g.mac.asked.length, 3, 'the Mac compares the digits each time');
  await until(() => p.g.mac.forgotten.includes(first), 'the helper forgets the one that never called');
  const ended = p.g
    .rows("SELECT body FROM audit_log WHERE kind = 'revoke'")
    .map((x) => JSON.parse(String(x['body'])) as JsonObject);
  assert.deepEqual(ended, [{ change: 'revoked', deviceId: first, by: 'host' }]);

  // Its first word ends all of this.
  assert.equal(await proves(), true);
  await p.phone.call('GET', '/devices');
  assert.equal(await proves(), false);
  assert.equal(kept(p, { id: former }), null);
  assert.equal((await claim()).body['code'], 'conflict');
  assert.equal(stateOf(second), 'enrolled');
});

test('successor.called_meanwhile: a device that calls while the digits are compared keeps its place', async (t) => {
  const { p, claim, scan, stateOf } = await cutOff(t);
  const first = await scan();
  const claimed = await claim();
  assert.equal(claimed.status, 200);
  await p.phone.call('GET', '/devices');
  const yes = p.phone.answerPairing(claimedId(claimed), true);
  await p.phone.raw('POST', '/pair/complete', yes, { unsigned: true });
  await until(
    () => p.g.rows("SELECT 1 FROM audit_log WHERE kind = 'pairing' AND body LIKE '%not_saved%'").length > 0,
  );
  assert.equal(stateOf(first), 'enrolled');
  assert.equal(stateOf(claimedId(claimed)), undefined);
});

test('successor.declined: a second scan that comes to nothing is not answered with the first device', async (t) => {
  const { p, claim, scan, stateOf } = await cutOff(t);
  const first = await scan();
  const claimed = await claim();
  const no = p.phone.answerPairing(claimedId(claimed), false);
  await p.phone.raw('POST', '/pair/complete', no, { unsigned: true });
  assert.equal((await p.phone.status()).body['code'], 'not_found');
  assert.equal(stateOf(first), 'enrolled');
  // It can scan once more.
  await scan();
  assert.equal(stateOf(first), 'revoked');
});

test('successor.limited: the place is for the same key alone, and not for a device that somebody said is not theirs', async (t) => {
  const { p, claim, scan, proves } = await cutOff(t);
  const other = await p.add('phone');
  await other.call('GET', '/devices');
  const first = await scan();

  // Another key that names the same former device takes nothing.
  const stranger = p.clients.device('phone');
  stranger.sign = newKey();
  const claimed = await claim(stranger);
  const yes = stranger.answerPairing(claimedId(claimed), true);
  await stranger.raw('POST', '/pair/complete', yes, { unsigned: true });
  await stranger.wait();
  await stranger.call('GET', '/devices');
  assert.equal(await proves(), true);

  await other.answer(cardOf(p, { id: first }), NOT_ME, 'one-tap');
  assert.equal(await proves(), false);
  assert.equal((await claim()).body['code'], 'device_revoked');
});

test('successor.ended_by_owner: a device that never called and was removed may still be scanned again', async (t) => {
  const { p, scan, proves } = await cutOff(t);
  const first = await scan();
  p.g.host.port('devices').revoke(first, 'cli');
  assert.equal(await proves(), true);
  const second = await scan();
  await p.phone.call('GET', '/devices');
  assert.equal(await proves(), false);
  // From here on it is a device like any other: removed is removed.
  p.g.host.port('devices').revoke(second, 'cli');
  await assert.rejects(scan(), (e: Refused) => e.code === 'device_revoked');
});

test('successor.limits: a nonce of 16 bytes, and with the greetings at most twenty a second', async (t) => {
  const p = await paired(t, { ledger: true });
  const ask = (nonce: string) => p.phone.raw('POST', '/pair/successor', { nonce }, { unsigned: true });
  assert.equal((await ask('abc')).body['code'], 'invalid_argument');
  for (let i = 0; i < 20; i++) assert.equal((await ask(p.phone.nonce())).status, 200);
  assert.equal((await ask(p.phone.nonce())).status, 429);
  await p.g.clock.advance(1001);
  assert.equal((await ask(p.phone.nonce())).status, 200);
});
