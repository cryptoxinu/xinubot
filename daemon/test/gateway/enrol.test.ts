import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DeviceChanged, JsonObject } from '@xinu/proto';
import { keyIdOf, newKey } from '@xinu/proto/keys';
import { canonicalJson, verifySignature } from '@xinu/proto/signing';
import { proofHolds } from '../../src/gateway/identity.ts';
import { trustList } from '../../src/policy/trust-feed.ts';
import { fakeGateway } from '../support/fake-gateway.ts';
import { ACK, cardOf, isTheirs, withThread } from '../support/newcomers.ts';
import { type Paired, paired } from '../support/paired.ts';
import { ScriptedClients, type ScriptedDevice, until } from '../support/scripted-client.ts';

const macOf = (p: Paired): ScriptedDevice => {
  const mac = p.clients.device('mac');
  mac.daemonPub = p.g.identity.publicKey;
  return mac;
};
const keys = (p: Paired, deviceId?: string): Record<string, unknown> =>
  Object.fromEntries(
    p.g
      .rows('SELECT key_id, state, retired_why, device_id FROM approval_keys')
      .filter((r) => deviceId === undefined || r['device_id'] === deviceId)
      .map((r) => [String(r['key_id']), r['retired_why'] ?? r['state']]),
  );
const resume = (d: ScriptedDevice, key = d.approve): Promise<JsonObject> =>
  d.change('POST', '/resume', { authority: d.own({ kind: 'resume' }, key) as unknown as JsonObject });

test('enrol.offer: a phone adds a Mac, which gets the tag until its first request', async (t) => {
  const p = await paired(t);
  const mac = macOf(p);
  const offer = mac.offer({ approve: true });
  const { deviceId } = await p.phone.enrol(offer, 'the-tag');
  assert.deepEqual(p.g.mac.enrolled[0]?.offer, offer, 'the helper gets the offer as it was shown');
  await mac.wait();
  assert.equal(mac.id, deviceId);
  assert.equal(mac.hostTag, 'the-tag');
  await mac.wait();
  assert.equal(mac.hostTag, 'the-tag', 'still there when an answer was lost');
  const keyId = mac.approve?.keyId ?? '';
  assert.equal(keys(p)[keyId], 'pending');

  // The first request makes the key active, and is served with it.
  await isTheirs(p, mac);
  await resume(mac);
  assert.equal(keys(p)[keyId], 'active');
  await mac.wait();
  assert.equal(mac.hostTag, undefined);
  const [row] = p.g.rows('SELECT kind, name, host_tag FROM devices WHERE id = ?', mac.id);
  assert.deepEqual({ ...row }, { kind: 'mac', name: 'A Mac', host_tag: null });
});

test('enrol.attacks: a wrong signer, a changed field, a used key and a helper that refuses', async (t) => {
  let allowed = false;
  const p = await paired(t, { wire: (h) => h.provide('hostApproval', { allowed: () => allowed }) });
  const { g, phone } = p;
  const mac = macOf(p);
  const refused = async (code: string, run: () => Promise<unknown>, name: string): Promise<void> => {
    await assert.rejects(run(), { code }, name);
    assert.equal(g.rows('SELECT id FROM devices').length, 1, name);
  };
  const cli = await p.add('cli');
  await cli.change('POST', `/devices/${cli.id}/revoke`);
  g.host.store.tx((tx) => tx.prepare('DELETE FROM devices WHERE id = ?').run([cli.id]));

  const offer = mac.offer({ approve: true });
  await refused(
    'bad_signature',
    () => {
      const owner = phone.own(
        { ...(JSON.parse(phone.ownDevice(offer).body) as { kind: 'device' }) },
        phone.sign,
      );
      return phone.change('POST', '/devices/enrol', {
        owner: owner as unknown as JsonObject,
        hostTag: '',
        proof: offer.proof,
      });
    },
    'signed by no approval key',
  );
  for (const change of [
    { name: 'Another' },
    { signPub: newKey().publicKey },
    { approvePub: newKey().publicKey },
    { hostInstalled: true },
    { offerId: 'another' },
    { offerExpiresAt: offer.expiresAt - 1 },
  ]) {
    await refused('bad_signature', () => phone.enrol(offer, '', change), JSON.stringify(change));
  }
  // The kind stands under the proof of the new device too.
  await refused('bad_signature', () => phone.enrol(offer, '', { deviceKind: 'phone' }), 'another kind');
  const pocket = p.clients.device('phone').offer({ approve: true, hostInstalled: true });
  await refused('invalid_argument', () => phone.enrol(pocket), 'a phone that runs Xinu Host');
  const beside = mac.offer({ approve: true, hostInstalled: true });
  await refused('policy_blocked', () => phone.enrol(beside), 'the switch is off');
  const reused = mac.offer({ approve: true });
  g.host.store.tx((tx) =>
    tx
      .prepare(
        `INSERT INTO approval_keys (key_id, device_id, pub, state, retired_at, retired_why, created_at)
         VALUES (?, ?, 'x', 'retired', 0, 'dropped', 0)`,
      )
      .run([mac.approve?.keyId ?? '', phone.id]),
  );
  await refused('conflict', () => phone.enrol(reused), 'a retired key');

  for (const [helper, code] of [
    ['no', 'policy_blocked'],
    ['fails', 'tool_failed'],
  ] as const) {
    g.mac.helper = helper;
    const next = mac.offer({ approve: true });
    await refused(code, () => phone.enrol(next), helper);
    await refused('conflict', () => phone.enrol(next), `${helper}: spent all the same`);
    await until(() => g.mac.keys.get(mac.approve?.keyId ?? '') !== 'pending');
  }
  g.mac.helper = 'yes';

  // The switch is what forbids it, not the Mac.
  allowed = true;
  const onHost = mac.offer({ approve: true, hostInstalled: true });
  await phone.enrol(onHost);
  await mac.wait();
  await isTheirs(p, mac);
  await resume(mac);
  allowed = false;
  await assert.rejects(resume(mac), { code: 'policy_blocked' });
  const { devices } = await phone.call('GET', '/devices');
  const row = (devices as JsonObject[]).find((d) => d['id'] === mac.id);
  assert.equal(row?.['canApprove'], false);
  assert.equal(row['hostInstalled'], true);
});

test('enrol.any_approver: a Mac adds a phone, which approves and adds the next one', async (t) => {
  const p = await withThread(t);
  const mac = await p.add('mac');
  // The owner has said on the phone that the Mac is theirs; until then it could not end the phone.
  const end = (): Promise<unknown> => mac.change('POST', `/devices/${p.phone.id}/revoke`);
  await assert.rejects(end(), { code: 'policy_blocked' });
  await p.phone.answer(cardOf(p, mac), ACK);
  // The first phone is gone. Nobody is at the host.
  await end();
  const asked = p.g.mac.asked.length;
  const phone = p.clients.device('phone');
  phone.daemonPub = p.g.identity.publicKey;
  const { deviceId } = await mac.enrol(phone.offer({ approve: true }));
  await phone.wait();
  assert.equal(phone.id, deviceId);
  await isTheirs(p, phone, mac);
  await resume(phone);
  const [row] = p.g.rows('SELECT kind, name, host_installed FROM devices WHERE id = ?', phone.id);
  assert.deepEqual(row, { kind: 'phone', name: 'A phone', host_installed: 0 });
  assert.equal(keys(p, phone.id)[phone.approve?.keyId ?? ''], 'active');
  assert.equal(p.g.mac.asked.length, asked, 'nobody was asked at the host');

  const second = macOf(p);
  await phone.enrol(second.offer({ approve: true }));
  await second.wait();
  await isTheirs(p, second, mac);
  await resume(second);

  // A key keeps its kind.
  const { sign } = second;
  const posing = p.clients.device('phone');
  posing.sign = sign;
  await assert.rejects(mac.enrol(posing.offer({ approve: true })), { code: 'conflict' });
  // Neither a device key alone nor a command line adds anybody.
  const cli = await p.add('cli');
  const wanted = p.clients.device('phone').offer();
  await assert.rejects(cli.enrol(wanted), { code: 'policy_blocked' });
});

test('enrol.told: every other device gets the event with the key that signed, the new one only its number', async (t) => {
  const p = await paired(t);
  const { g, phone } = p;
  const mac = await p.add('mac');
  await phone.sync();
  await mac.sync();
  await mac.connect();
  const added = p.clients.device('phone');
  added.daemonPub = g.identity.publicKey;
  added.cursor = mac.cursor;
  await mac.enrol(added.offer({ approve: true }));
  await added.wait();
  await until(() => mac.applied().some((e) => e.type === 'device.enrolled'), 'the event on the stream');
  await phone.sync();
  await added.sync();
  for (const d of [phone, mac]) {
    const event = d.applied().find((e) => e.type === 'device.enrolled' && e.payload.device.id === added.id);
    assert.ok(event?.type === 'device.enrolled');
    assert.equal(event.payload.signedBy, mac.approve?.keyId);
    assert.deepEqual([event.payload.device.kind, event.payload.device.name], ['phone', 'A phone']);
  }
  const types = added.applied().map((e) => e.type);
  assert.ok(!types.includes('device.enrolled'));
  // Nor the question about itself.
  assert.equal(types.filter((type) => type === 'withheld').length, 2);

  // "This was not me."
  const enrolled = phone.applied().filter((e) => e.type === 'device.enrolled');
  await phone.change('POST', `/devices/${enrolled.at(-1)?.payload.device.id}/revoke`);
  await assert.rejects(added.call('GET', '/inbox'), { code: 'device_revoked' });

  // A new approval key of a Mac that is known is an enrolment as well.
  await phone.enrol(mac.offer({ approve: true }));
  await phone.sync();
  const last = phone
    .applied()
    .filter((e) => e.type === 'device.enrolled')
    .at(-1);
  assert.deepEqual([last?.payload.device.id, last?.payload.signedBy], [mac.id, phone.approve?.keyId]);
});

test('enrol.attacks: a crash after the yes of the helper leaves no key in force', async (t) => {
  const p = await paired(t);
  const mac = macOf(p);
  const offer = mac.offer({ approve: true });
  p.g.mac.meanwhile = () => new Promise(() => undefined);
  void p.phone.enrol(offer).catch(() => undefined);
  await until(() => p.g.mac.enrolled.length === 1);
  await p.g.restart();
  const id = p.g.mac.enrolled[0]?.deviceId ?? '';
  await until(() => p.g.mac.forgotten.includes(id));
  assert.equal(p.g.mac.keys.get(mac.approve?.keyId ?? ''), 'retired');
  assert.equal(p.g.rows('SELECT id FROM devices').length, 1);
  p.g.mac.meanwhile = () => undefined;
  await assert.rejects(p.phone.enrol(offer), { code: 'conflict' });
});

test('offers.times_and_spent: 120 seconds, never from the future, once, a restart included', async (t) => {
  const p = await paired(t);
  const { g, phone } = p;
  const mac = macOf(p);
  const now = g.clock.now();
  await assert.rejects(phone.enrol(mac.offer({ issuedAt: now - 121_000 })), { code: 'approval_expired' });
  await assert.rejects(phone.enrol(mac.offer({ issuedAt: now + 1 })), { code: 'approval_expired' });
  await assert.rejects(phone.enrol(mac.offer({ life: 120_001 })), { code: 'approval_expired' });
  await assert.rejects(phone.enrol(mac.offer({ issuedAt: now - 60_000, life: 60_000 })), {
    code: 'approval_expired',
  });
  const edge = mac.offer({ issuedAt: now - 119_999 });
  await phone.enrol(edge);

  const other = macOf(p);
  const used = other.offer();
  g.mac.helper = 'no';
  await assert.rejects(phone.enrol(used), { code: 'policy_blocked' });
  g.mac.helper = 'yes';
  await g.restart();
  await assert.rejects(phone.enrol(used), { code: 'conflict' });
  await phone.enrol(other.offer());

  // At the host a declined offer is spent too.
  const lone = await fakeGateway(t);
  const third = new ScriptedClients(t, lone).device('mac');
  const shown = third.offer();
  const { pairingId } = lone.host.port('pairing').openOffer(shown);
  assert.equal(await lone.host.port('pairing').confirmOffer(pairingId, null), 'declined');
  await lone.restart();
  assert.throws(() => lone.host.port('pairing').openOffer(shown), { code: 'conflict' });
});

test('enrol.at_host: both answers, no approval key, and only while nobody can approve', async (t) => {
  const g = await fakeGateway(t);
  const clients = new ScriptedClients(t, g);
  const mac = clients.device('mac');
  mac.daemonPub = g.identity.publicKey;
  const pairing = g.host.port('pairing');
  assert.throws(() => pairing.openOffer(mac.offer({ approve: true })), { code: 'policy_blocked' });
  // A phone has the code there.
  assert.throws(() => pairing.openOffer(clients.device('phone').offer()), { code: 'policy_blocked' });

  // A no on either side, and silence.
  for (const end of ['host', 'mac', 'time'] as const) {
    const offer = mac.offer();
    const opened = pairing.openOffer(offer);
    assert.match(opened.sixDigits, /^\d{6}$/);
    assert.equal(opened.expiresAt, offer.expiresAt);
    const said = pairing.confirmOffer(opened.pairingId, end === 'host' ? null : 'tag');
    if (end === 'mac') {
      await mac.raw('POST', '/pair/complete', mac.answerPairing(opened.deviceId, false), { unsigned: true });
    }
    if (end === 'time') await g.clock.advance(120_001);
    assert.equal(await said, 'declined', end);
    assert.equal((await mac.status()).body['code'], 'not_found');
    assert.deepEqual(g.rows('SELECT id FROM devices'), []);
  }

  const opened = pairing.openOffer(mac.offer());
  const said = pairing.confirmOffer(opened.pairingId, 'tag');
  const answer = await mac.raw('POST', '/pair/complete', mac.answerPairing(opened.deviceId, true), {
    unsigned: true,
  });
  assert.equal(answer.status, 200);
  assert.equal(await said, 'active');
  await mac.wait();
  assert.equal(mac.hostTag, 'tag');
  await mac.call('GET', '/inbox');

  const phone = clients.device('phone');
  await phone.pair(pairing.begin().qr);
  assert.throws(() => pairing.openOffer(clients.device('mac').offer()), { code: 'conflict' });
});

test('approval_key.replace: the old key signs until the first request with the new one, and never after', async (t) => {
  const revoked: string[] = [];
  const p = await paired(t, {
    ledger: true,
    wire: (h) =>
      h.extend('devices', (d) =>
        d.onRevoked((_t, id, o) => revoked.push(`${o.approvalOnly} ${id} ${o.keyIds.join()}`)),
      ),
  });
  const { g, phone } = p;
  const mac = await p.add('mac');
  await mac.sync();
  const old = mac.approve ?? newKey();
  const offer = mac.offer({ approve: true });
  const { deviceId } = await phone.enrol(offer);
  assert.equal(deviceId, mac.id, 'the device keeps its id');
  assert.deepEqual(keys(p, mac.id), { [old.keyId]: 'active', [mac.approve?.keyId ?? '']: 'pending' });
  assert.deepEqual(revoked, []);
  await isTheirs(p, mac);
  // Signed with the old key before the switch, brought with the request that makes it.
  const authority = mac.own({ kind: 'resume' }, old) as unknown as JsonObject;
  await assert.rejects(mac.change('POST', '/resume', { authority }), { code: 'bad_signature' });
  assert.deepEqual(keys(p, mac.id), { [old.keyId]: 'replaced', [mac.approve?.keyId ?? '']: 'active' });
  await assert.rejects(resume(mac, old), { code: 'bad_signature' });
  await resume(mac);
  assert.deepEqual(revoked, [`true ${mac.id} ${old.keyId}`]);
  await until(() => g.mac.calls.includes(`retire ${old.keyId} for ${mac.approve?.keyId}`));
  assert.equal(g.mac.keys.get(mac.approve?.keyId ?? ''), 'active');

  await phone.sync();
  const told = phone.applied().map((e) => e.payload as DeviceChanged);
  const event = told.find((e) => e.change === 'approval_key_replaced');
  const proven = canonicalJson({ v: 1, kind: 'key', id: old.keyId, refs: [mac.id] });
  assert.ok(event?.proof !== undefined && verifySignature(proven, event.proof.sig, g.identity.publicKey));
  assert.equal(event.proof.keyId, keyIdOf(g.identity.publicKey));
  // The line as it stands in the ledger: the device record names the new key, never the one that ended.
  assert.deepEqual(event.entry, { kind: 'key', id: old.keyId, refs: [mac.id], proof: event.proof });
  assert.equal(event.device.approvalKeyId, mac.approve?.keyId);
});

test('device.changed: a dropped key and a revoked device come with the whole line of the ledger', async (t) => {
  const p = await paired(t, { ledger: true });
  const { g, phone } = p;
  const mac = await p.add('mac');
  const other = await p.add('phone');
  const [macKey = '', otherKey = ''] = [mac.approve?.keyId, other.approve?.keyId];
  await phone.change('POST', `/devices/${mac.id}/drop-approval`, { keyId: macKey });
  await phone.change('POST', `/devices/${other.id}/revoke`);
  await phone.sync();
  const lines = phone.applied().flatMap((e) => (e.payload as DeviceChanged).entry ?? []);
  assert.deepEqual(
    lines.map(({ kind, id, refs }) => ({ kind, id, refs })),
    [
      { kind: 'key', id: macKey, refs: [mac.id] },
      { kind: 'device', id: other.id, refs: [otherKey] },
    ],
  );
  for (const { proof, ...line } of lines)
    assert.ok(proofHolds({ v: 1, ...line }, proof, [g.identity.publicKey]), line.id);
  // The same lines that a snapshot hands to a device that was away.
  const { missed } = await phone.snapshot(0);
  assert.deepEqual(
    missed.map(({ kind, id, refs, proof }) => ({ kind, id, refs, proof })),
    lines,
  );
});

test('approval_key.replace: one that stops half-way leaves the old key in force and the device paired', async (t) => {
  const p = await paired(t);
  const { g, phone } = p;
  const mac = await p.add('mac');
  const old = mac.approve ?? newKey();
  await isTheirs(p, mac);

  // Stopped between the yes of the helper and the row of the daemon.
  const first = mac.offer({ approve: true });
  const lost = mac.approve?.keyId ?? '';
  g.mac.meanwhile = () => new Promise(() => undefined);
  void phone.enrol(first).catch(() => undefined);
  await until(() => g.mac.enrolled.at(-1)?.offer === undefined || g.mac.enrolled.length === 2);
  await g.restart();
  g.mac.meanwhile = () => undefined;
  await until(() => g.mac.calls.includes(`retire ${lost}`));
  assert.deepEqual(g.mac.forgotten, [], 'the device is not forgotten');
  assert.equal(g.mac.keys.get(lost), 'retired');
  await resume(mac, old);

  // Never used: after five minutes it is dropped.
  g.clock.passes = 1;
  await phone.enrol(mac.offer({ approve: true }));
  g.clock.passes = 0;
  const late = mac.approve?.keyId ?? '';
  await g.clock.advance(300_002);
  assert.equal(keys(p)[late], 'dropped');
  await until(() => g.mac.calls.includes(`retire ${late}`));
  await isTheirs(p, mac);
  await resume(mac, old);

  // A Mac that never came at all goes as a whole, also when the time went on between two looks at the clock.
  const other = macOf(p);
  g.clock.passes = 1;
  const { deviceId } = await phone.enrol(other.offer({ approve: true }));
  g.clock.passes = 0;
  await g.clock.advance(300_002);
  const [row] = g.rows('SELECT state FROM devices WHERE id = ?', deviceId as string);
  assert.equal(row?.['state'], 'revoked');
});

test('approval_key.replace: a write that fails changes nothing, and the next request does it', async (t) => {
  const p = await paired(t);
  const mac = await p.add('mac');
  const old = mac.approve ?? newKey();
  const offer = mac.offer({ approve: true });
  const next = mac.approve?.keyId ?? '';
  // The audit entry is the last write of each transaction.
  p.g.audit.fails = true;
  await assert.rejects(p.phone.enrol(offer), { code: 'tool_failed' });
  await until(() => p.g.mac.calls.includes(`retire ${next}`));
  assert.deepEqual(keys(p, mac.id), { [old.keyId]: 'active' });
  p.g.audit.fails = false;
  await p.phone.enrol(mac.offer({ approve: true }));
  const newest = mac.approve?.keyId ?? '';
  await isTheirs(p, mac);
  p.g.audit.fails = true;
  await mac.call('GET', '/inbox');
  assert.deepEqual(keys(p, mac.id), { [old.keyId]: 'active', [newest]: 'pending' });
  await resume(mac, old);
  p.g.audit.fails = false;
  await mac.call('GET', '/inbox');
  assert.deepEqual(keys(p, mac.id), { [old.keyId]: 'replaced', [newest]: 'active' });
});

test('approval_key.replace: a first key that is replaced before the device came leaves the new one in force', async (t) => {
  const p = await paired(t);
  const mac = macOf(p);
  await p.phone.enrol(mac.offer({ approve: true }));
  const first = mac.approve?.keyId ?? '';
  // The answer was lost, and the Mac shows a new code. Xinu Host has counted its first key at once.
  await p.phone.enrol(mac.offer({ approve: true }));
  const second = mac.approve?.keyId ?? '';
  await mac.wait();
  await until(() => p.g.mac.keys.get(first) === 'retired');
  assert.equal(p.g.mac.keys.get(second), 'pending');
  await isTheirs(p, mac);
  await mac.call('GET', '/inbox');
  await until(() => p.g.mac.keys.get(second) === 'active');
  await resume(mac);
  assert.deepEqual(keys(p, mac.id), { [first]: 'dropped', [second]: 'active' });
  // Whoever is told the whole list again hears the same.
  const said = p.g.host.store.readTx(trustList).filter((c) => c.kind === 'key_retired');
  assert.deepEqual(said, [{ kind: 'key_retired', keyId: first, activates: second }]);
  // To the owner nothing was replaced: the first key was never used.
  const changes = p.g
    .rows("SELECT payload FROM events WHERE type = 'device.changed' ORDER BY seq")
    .map((e) => JSON.parse(String(e['payload'])) as DeviceChanged)
    .filter((e) => e.device.id === mac.id)
    .map((e) => e.change);
  assert.ok(changes.includes('paired') && !changes.includes('approval_key_replaced'));
});

test('approval_key.replace: the helper that was away is told at the next start', async (t) => {
  const p = await paired(t);
  const mac = await p.add('mac');
  const old = mac.approve?.keyId ?? '';
  await p.phone.enrol(mac.offer({ approve: true }));
  const call = `retire ${old} for ${mac.approve?.keyId}`;
  const retire = p.g.mac.retire.bind(p.g.mac);
  p.g.mac.retire = () => Promise.reject(new Error('away'));
  await mac.call('GET', '/inbox');
  await p.g.stop();
  assert.ok(!p.g.mac.calls.includes(call));
  p.g.mac.retire = retire;
  await p.g.restart();
  await until(() => p.g.mac.calls.includes(call));
});

test('approval_key.drop: ends the key for good and keeps the device', async (t) => {
  const revoked: string[] = [];
  const p = await paired(t, {
    wire: (h) =>
      h.extend('devices', (d) =>
        d.onRevoked((_t, id, o) => revoked.push(`${o.approvalOnly} ${id} ${o.keyIds.join()}`)),
      ),
  });
  const { g, phone } = p;
  const mac = await p.add('mac');
  await mac.sync();
  await mac.connect();
  const keyId = mac.approve?.keyId ?? '';
  const drop = (d: ScriptedDevice, more: JsonObject = {}, id = mac.id): Promise<JsonObject> =>
    d.change('POST', `/devices/${id}/drop-approval`, { keyId, ...more });
  await assert.rejects(drop(phone, {}, phone.id), { code: 'not_found' });
  await assert.rejects(drop(phone, { hostInstalled: true }), { code: 'policy_blocked' });
  assert.equal(keys(p)[keyId], 'active');
  // A replacement that waits is not made active by the end of the old key.
  await phone.enrol(mac.offer({ approve: true }));
  const next = mac.approve?.keyId ?? '';
  await drop(phone);
  assert.deepEqual(keys(p, mac.id), { [keyId]: 'dropped', [next]: 'pending' });
  assert.deepEqual(revoked, [`true ${mac.id} ${keyId}`]);
  await until(() => g.mac.calls.includes(`retire ${keyId}`));
  assert.equal(g.mac.keys.get(next), 'pending');
  await drop(phone);
  assert.equal(revoked.length, 1, 'a repeat changes nothing');
  await until(() =>
    mac.applied().some((e) => (e.payload as DeviceChanged).change === 'approval_key_dropped'),
  );
  assert.equal(mac.closed, null, 'its stream stays open');

  // The next request makes the waiting key active, at the helper too.
  await mac.call('GET', '/inbox');
  await until(() => g.mac.keys.get(next) === 'active');
  await isTheirs(p, mac);
  await drop(mac, { keyId: next, hostInstalled: true });
  await assert.rejects(resume(mac), { code: 'bad_signature' });
  const [row] = g.rows('SELECT state, host_installed FROM devices WHERE id = ?', mac.id);
  assert.deepEqual({ ...row }, { state: 'enrolled', host_installed: 1 });
  await mac.change('POST', '/pause');
  await assert.rejects(phone.enrol({ ...mac.offer(), approvePub: '' }), { code: 'bad_signature' });
});
