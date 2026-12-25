import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { newKey } from '@xinu/proto/keys';
import { successorProof } from '@xinu/proto/signing';
import { daemonKeyHash } from '../../src/gateway/identity.ts';
import { type Paired, paired } from '../support/paired.ts';
import type { ScriptedDevice } from '../support/scripted-client.ts';

const secretOf = (): string => randomBytes(32).toString('base64url');
const give = (d: ScriptedDevice, secret: string): Promise<JsonObject> =>
  d.change('POST', '/devices/continuity', { secret });
const kept = ({ g }: Paired, d: ScriptedDevice): unknown =>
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

test('successor.again: one that has paired again needs no proof, and its old secret is gone', async (t) => {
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
  assert.deepEqual(
    p.g.rows('SELECT id FROM devices WHERE continuity IS NOT NULL').map((d) => d['id']),
    [mac.id],
  );
  const nonce = p.clients.device('phone').nonce();
  assert.deepEqual(await succeeds(p, nonce), [proofOf(p, ofMac, nonce)]);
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
