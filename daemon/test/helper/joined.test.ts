import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { systemClock } from '../../src/clock.ts';
import { freePort, program } from '../support/program.ts';
import { ScriptedClients, until } from '../support/scripted-client.ts';
import { codeIs, tempRoot } from '../support/temp-store.ts';

/** The real daemon, the lines of Xinu Host and a phone: each step of the pairing window and of a revocation. */
void test('joined.mac: a pairing, a no on the phone and a revocation go by the same names on both sides', async (t) => {
  const port = await freePort();
  const d = program(t, tempRoot(t), port);
  await d.says('"step":"work"');
  const mac = d.helper;
  const clients = new ScriptedClients(t, { port, clock: systemClock });
  const asked = (method: string): JsonObject[] =>
    mac.calls.filter((c) => c.method === method).map((c) => c.params as JsonObject);

  const status = await mac.call('daemon.status', {});
  assert.deepEqual([status.serving, status.port, status.paused], [true, port, false]);

  const begun = await mac.call('daemon.pairing_begin', {});
  const phone = await clients.device('phone').pair(begun.qr);
  const [first] = asked('system.local_auth').map((p) => p['purpose'] as JsonObject);
  assert.deepEqual([first?.['pairingId'], first?.['deviceId']], [begun.pairingId, phone.id]);

  // The phone says no before the owner has answered at the Mac, which hears it by the name of that attempt.
  const { promise: answered, resolve: answer } = Promise.withResolvers<void>();
  mac.ownerThinks = answered;
  const next = await mac.call('daemon.pairing_begin', {});
  const other = clients.device('phone');
  const claimed = await other.raw('POST', '/pair/complete', other.claim(next.qr), { unsigned: true });
  other.daemonPub = claimed.body['daemonPub'] as string;
  const no = other.answerPairing(claimed.body['deviceId'] as string, false);
  await other.raw('POST', '/pair/complete', no, { unsigned: true });
  await until(() => asked('system.pairing_cancel').length === 1, 'the end at the Mac');
  assert.deepEqual(asked('system.pairing_cancel'), [{ pairingId: next.pairingId }]);
  answer();

  // A revocation that waited at the Mac: done once, done again, and an answer for one that nobody knows.
  assert.deepEqual(await mac.call('daemon.device_revoke', { deviceId: phone.id }), { ok: true });
  assert.deepEqual(await mac.call('daemon.device_revoke', { deviceId: phone.id }), { ok: true });
  const unknown = { deviceId: 'dev_01JZ0000000000000000000000' };
  await assert.rejects(mac.call('daemon.device_revoke', unknown), codeIs('not_found'));
  const { devices } = await mac.call('daemon.device_list', {});
  assert.deepEqual(
    devices.map((x) => [x.id, x.state]),
    [[phone.id, 'revoked']],
  );
  await until(() => asked('system.device_revoked').some((p) => p['deviceId'] === phone.id), 'the revocation');
  await mac.call('daemon.shutdown', {});
  assert.equal(await d.ended, 0);
});
