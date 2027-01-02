import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ClientEntry, LedgerAnswer, ProofBody } from '@xinu/proto';
import { newKey } from '@xinu/proto/keys';
import { putMeta } from '../../src/backup/claim.ts';
import { signProof } from '../../src/gateway/identity.ts';
import type { XinuError } from '../../src/errors.ts';
import type { IdentityKey } from '../../src/gateway/ports.ts';
import { noteRestored, waitFor } from '../../src/restore/restored.ts';
import { openOf } from '../../src/store/index.ts';
import { rest } from '../support/engine-start.ts';
import { identityOf } from '../support/fake-gateway.ts';
import { type LedgerLab, ledgerLab } from '../support/ledger-lab.ts';
import type { Signer } from '../support/signer.ts';

const TOMB = (n: number): string => `tmb_${String(n).padStart(26, '0')}`;
const by = (key: IdentityKey, kind: ProofBody['kind'], id: string, refs: string[]): ClientEntry => ({
  ...{ kind, id, refs, proof: signProof(key, { v: 1, kind, id, refs }) },
});
const send = (x: LedgerLab, from: Signer, entries: ClientEntry[]): Promise<LedgerAnswer> =>
  x.p.route<LedgerAnswer>('POST /sync/ledger', { body: { entries } }, x.p.context(from));
const notices = (x: LedgerLab): string[] =>
  x.p
    .cards('notice')
    .flatMap((c) => (c.body['code'] === 'ledger_from_client' ? [c.body['text'] as string] : []));

const nothingEnded = {
  ...{ expired: 0, unconfirmed: [], devicesRevoked: 0, draftsExpired: 0 },
  ...{ grantsSuspended: [], automationsHeld: 0, accountsToSignIn: [] },
};

/** What a restore leaves of trust: a new key, every device revoked at its time and no line about it. */
async function restored(x: LedgerLab, former: IdentityKey): Promise<IdentityKey> {
  const now = identityOf(newKey());
  x.setIdentity(now);
  await x.p.crash();
  const at = x.p.clock.now();
  x.p.tx((t) => {
    t.prepare("UPDATE devices SET state = 'revoked', revoked_at = ? WHERE state = 'enrolled'").run([at]);
    t.prepare(
      "UPDATE approval_keys SET state = 'retired', retired_why = 'revoked', retired_at = ? WHERE state <> 'retired'",
    ).run([at]);
    putMeta(t, 'former_identity_keys', JSON.stringify([former.publicKey()]), at);
    const from = { kind: 'restore' as const, set: 'x', startedAt: 1, epoch: 2, setAt: 1, auditN: 0 };
    noteRestored(t, { ...from, at, lost: [], lostBefore: [] }, nothingEnded);
  });
  await x.p.crash();
  return now;
}

test('ledger_port.clients: a device that pairs after a restore says first what it knows, and that is done', async (t) => {
  const old = identityOf(newKey());
  const x = await ledgerLab(t, { identity: old });
  const [m1, m2] = [x.message('one'), x.message('two')];
  const [phone, stolen] = [x.p.device('phone', { kind: 'phone' }), x.p.device('stolen')];
  await restored(x, old);
  const { ledger } = x;
  assert.deepEqual(
    [ledger.revoked(phone.deviceId, ''), x.lines().length],
    [false, 0],
    'what only the restore revoked may pair again',
  );

  const again = x.p.device('phone again', { kind: 'phone' });
  const mac = x.p.device('mac', { kind: 'mac' });
  assert.deepEqual([ledger.pending(again.deviceId), ledger.pending(mac.deviceId)], [true, true]);
  // The answer that the old daemon had given to this phone.
  x.p.tx((t2) => {
    t2.prepare("UPDATE devices SET sign_pub = 'same' WHERE id IN (?, ?)").run([
      phone.deviceId,
      again.deviceId,
    ]);
    openOf(t2)
      .db.prepare(
        `INSERT INTO client_ops (device_id, client_op_id, route, body_digest, status, response, created_at)
         VALUES (?, 'op-old', 'POST /threads', 'd', '200', '{"it":"is done"}', 0)`,
      )
      .run([phone.deviceId]);
  });
  const halted = x.backups.told.length;
  const answer = await send(x, again, [
    by(old, 'purge', TOMB(1), [m1]),
    by(old, 'device', stolen.deviceId, [stolen.keyId]),
  ]);
  assert.deepEqual(answer, { applied: [TOMB(1), stolen.deviceId], open: [] });
  assert.equal(ledger.pending(again.deviceId), true, 'not before it is done');
  await rest();
  assert.equal(ledger.pending(again.deviceId), false);
  assert.equal(x.blocks(m1), '[]');
  assert.equal(ledger.revoked(stolen.deviceId, ''), true);
  assert.ok(x.backups.told.slice(halted).includes('halt'), 'no plain copy of a backup keeps it');
  assert.equal(notices(x).length, 1);
  assert.match(String(notices(x)[0]), /2 things .* from the restore on/);
  assert.deepEqual(
    x.p.f.store?.findOp({
      ...{ deviceId: again.deviceId, clientOpId: 'op-old', route: 'POST /threads', bodyDigest: 'd' },
    })?.response,
    { it: 'is done' },
    'what was accepted before the restore is not taken twice',
  );

  // Once for each enrolment, and a repeat of a lost answer says the same.
  const twice = await send(x, again, [by(old, 'purge', TOMB(1), [m1]), by(old, 'purge', TOMB(2), [m2])]);
  assert.deepEqual(twice, { applied: [TOMB(1)], open: [TOMB(2)] });
  assert.match(x.blocks(m2), /two/);

  // The Mac was away. It knows of one more, days later, while everything runs.
  await x.p.clock.advance(2 * 24 * 60 * 60_000);
  x.purger.remaining = ['home:notes'];
  assert.deepEqual((await send(x, mac, [by(old, 'purge', TOMB(2), [m2])])).applied, [TOMB(2)]);
  await rest();
  assert.deepEqual([x.blocks(m2), ledger.pending(mac.deviceId)], ['[]', false]);
  assert.match(String(notices(x)[1]), /One file that holds it could not be cleaned/);
  assert.equal(ledger.since(0, ledger.head(), 9).length, 3);
  const node = x.p.device('node', { kind: 'node' });
  assert.equal(ledger.pending(node.deviceId), false, 'a node keeps no ledger');
  const quiet = x.p.device('new phone', { kind: 'phone' });
  assert.equal(ledger.pending(quiet.deviceId), true);
  assert.deepEqual(await send(x, quiet, []), { applied: [], open: [] });
  assert.equal(ledger.pending(quiet.deviceId), false);
  await x.p.crash();
  assert.equal(x.ledger.pending(quiet.deviceId), false, 'also after a start');
});

test('ledger_port.clients: one that the restore revoked and the owner gives up ends all that hangs on it', async (t) => {
  const old = identityOf(newKey());
  const x = await ledgerLab(t, { identity: old });
  const phone = x.p.device('phone', { kind: 'phone' });
  await restored(x, old);
  const told: string[][] = [];
  const devices = x.p.port('devices');
  devices.onRevoked((_, id, { approvalOnly, keyIds }) => told.push([id, String(approvalOnly), ...keyIds]));
  devices.revoke(phone.deviceId, 'owner');
  assert.deepEqual(told, [[phone.deviceId, 'false', phone.keyId]]);
  assert.equal(x.ledger.revoked(phone.deviceId, ''), true);
  const lines = x.ledger.head();
  devices.revoke(phone.deviceId, 'owner');
  assert.equal(x.ledger.head(), lines, 'one line is enough');
});

test('ledger_port.clients: one whose end the ledger has already ends for the listeners too', async (t) => {
  const old = identityOf(newKey());
  const x = await ledgerLab(t, { identity: old });
  const phone = x.p.device('phone', { kind: 'phone' });
  x.p.port('devices').revoke(phone.deviceId, 'owner');
  // An older backup brings it back, and the restore revokes it like every other device.
  await restored(x, old);
  assert.equal(x.ledger.revoked(phone.deviceId, ''), true);
  const lines = x.ledger.head();
  const told: string[][] = [];
  const devices = x.p.port('devices');
  devices.onRevoked((_, id, { approvalOnly, keyIds }) => told.push([id, String(approvalOnly), ...keyIds]));
  devices.revoke(phone.deviceId, 'owner');
  assert.deepEqual(told, [[phone.deviceId, 'false', phone.keyId]]);
  assert.equal(x.ledger.head(), lines, 'without a second line');
});

test('ledger_port.clients: a kill or a failure before it is done is made good before anything listens', async (t) => {
  const old = identityOf(newKey());
  const x = await ledgerLab(t, { identity: old });
  const [m1, m2] = [x.message('one'), x.message('two')];
  await restored(x, old);
  const [a, b] = [x.p.device('a'), x.p.device('b')];
  x.purger.failsOnce = true;
  await send(x, a, [by(old, 'purge', TOMB(1), [m1])]);
  await rest();
  assert.deepEqual([x.ledger.pending(a.deviceId), x.meta('ledger_n')], [true, null]);
  await x.p.clock.advance(31_000);
  await rest();
  assert.deepEqual([x.ledger.pending(a.deviceId), x.meta('ledger_n'), x.blocks(m1)], [false, '1', '[]']);

  x.purger.failsOnce = true;
  await send(x, b, [by(old, 'purge', TOMB(2), [m2])]);
  await x.p.crash();
  assert.deepEqual([x.ledger.pending(b.deviceId), x.meta('ledger_n'), x.blocks(m2)], [false, '2', '[]']);
  assert.deepEqual(x.purger.again, [`purge ${TOMB(2)}`]);
});

test('ledger_port.clients: when one line of a device cannot be written, those before it are done all the same', async (t) => {
  const old = identityOf(newKey());
  const x = await ledgerLab(t, { identity: old });
  const [m1, m2] = [x.message('one'), x.message('two')];
  await restored(x, old);
  const phone = x.p.device('phone', { kind: 'phone' });
  const [one, two] = [by(old, 'purge', TOMB(1), [m1]), by(old, 'purge', TOMB(2), [m2])];
  const broken = { ...two, kind: 'key', refs: null } as unknown as ClientEntry;
  assert.throws(() => x.p.tx((t2) => x.ledger.apply(t2, phone.deviceId, [one, broken])));
  assert.equal(x.lines().length, 1, 'the first is on the disk');
  await rest();
  assert.equal(x.blocks(m1), '[]');
  assert.equal(x.ledger.pending(phone.deviceId), true, 'it says all of it again');
  assert.deepEqual((await send(x, phone, [one, two])).applied, [TOMB(1), TOMB(2)]);
  await rest();
  await x.p.crash();
  assert.deepEqual([x.blocks(m1), x.blocks(m2), x.meta('ledger_n')], ['[]', '[]', '2']);
});

test('ledger_port.clients: until a purge is done, neither another device that knows of it nor a resume goes ahead', async (t) => {
  const old = identityOf(newKey());
  const x = await ledgerLab(t, { identity: old });
  const m = x.message('one');
  const was = x.p.device('phone', { kind: 'phone' });
  await restored(x, old);
  const [phone, mac] = [x.p.device('phone again', { kind: 'phone' }), x.p.device('mac', { kind: 'mac' })];
  x.p.tx((t2) => {
    t2.prepare("UPDATE devices SET sign_pub = 'same' WHERE id IN (?, ?)").run([was.deviceId, phone.deviceId]);
    waitFor(t2, [was.deviceId], x.p.clock.now());
  });
  const engine = x.p.port('engine');
  await engine.pause('host');
  const reasonOf = (reason: string) => (e: unknown) => {
    assert.equal((e as XinuError).details?.['reason'], reason);
    return true;
  };
  await assert.rejects(engine.resume('host'), reasonOf('ledger_missing'));

  const purge = by(old, 'purge', TOMB(1), [m]);
  const tried = Promise.withResolvers<void>();
  Object.assign(x.purger, { held: tried.promise, failsOnce: true });
  await send(x, phone, [purge]);
  assert.deepEqual((await send(x, mac, [purge])).applied, [TOMB(1)]);
  assert.match(x.blocks(m), /one/);
  assert.equal(x.ledger.pending(phone.deviceId), true);
  assert.equal(x.ledger.pending(mac.deviceId), true, 'it would show again what it had removed itself');
  await assert.rejects(engine.resume('host'), reasonOf('ledger_owed'));

  // It cannot be done: the owner is not locked out, nothing runs where it may be, and the devices wait on.
  tried.resolve();
  await rest();
  assert.equal(x.ledger.isClosed('work'), true);
  assert.deepEqual([x.ledger.pending(phone.deviceId), x.ledger.pending(mac.deviceId)], [true, true]);
  await engine.resume('host');
  assert.equal(x.meta('paused'), '0');

  await x.p.clock.advance(31_000);
  await rest();
  assert.equal(x.blocks(m), '[]');
  assert.deepEqual([x.ledger.pending(phone.deviceId), x.ledger.pending(mac.deviceId)], [false, false]);
  assert.equal(notices(x).length, 1, 'told once, for the device that brought it');
  assert.equal(x.ledger.isClosed('work'), false);
});

test('ledger_port.proofs: without the word of this Mac nothing is removed or revoked, and the owner hears of it', async (t) => {
  const old = identityOf(newKey());
  const x = await ledgerLab(t, { identity: old });
  const m = x.message('one');
  const now = await restored(x, old);
  const [phone, other] = [x.p.device('phone', { kind: 'phone' }), x.p.device('other')];
  const good = by(old, 'purge', TOMB(1), [m]);
  const bad: ClientEntry[] = [
    by(identityOf(newKey()), 'purge', TOMB(2), [m]),
    { ...good, id: TOMB(3) },
    { ...by(old, 'device', other.deviceId, [other.keyId]), refs: [] },
    { ...by(old, 'key', other.keyId, [other.deviceId]), proof: { ...good.proof, sig: 'AAAA' } },
  ];
  const open = await send(x, phone, bad);
  assert.deepEqual(open, { applied: [], open: bad.map((e) => e.id) });
  await rest();
  assert.match(x.blocks(m), /one/);
  assert.deepEqual([x.deviceState(other.deviceId), x.keyState(other.keyId)], ['enrolled', 'active']);
  assert.equal(x.lines().length, 0);
  assert.equal(notices(x).length, 1);
  assert.match(String(notices(x)[0]), /“A device” says .* Nothing was changed/);
  await send(x, phone, bad);
  assert.equal(notices(x).length, 1, 'a device that says it again is not heard twice a day');
  assert.equal(x.p.auditRows('ledger').length, 1);

  const mac = x.p.device('mac');
  assert.deepEqual((await send(x, mac, [good])).applied, [TOMB(1)], 'the key from before the restore counts');
  await rest();
  assert.equal(x.blocks(m), '[]');
  const third = x.p.device('third');
  const answer = await send(x, third, [by(now, 'key', other.keyId, [other.deviceId])]);
  assert.deepEqual(answer.applied, [other.keyId]);
  await rest();
  assert.equal(x.keyState(other.keyId), 'retired');
});
