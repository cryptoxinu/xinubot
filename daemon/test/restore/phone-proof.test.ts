import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { successorProof } from '@xinu/proto/signing';
import { newMac } from '../support/new-mac.ts';
import type { ScriptedDevice } from '../support/scripted-client.ts';
import { onNewMac, pairAgain, says, usedDaemon } from '../support/used-daemon.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';

/** What the app does: it keeps 32 random bytes with its keys and gives them once after its pairing. */
async function gives(phone: ScriptedDevice): Promise<Buffer> {
  const secret = randomBytes(32);
  await phone.change('POST', '/devices/continuity', { secret: secret.toString('base64url') });
  return secret;
}

/** Whether the daemon behind this code proves the secret, before the phone has said anything about itself. */
async function proves(d: WholeDaemon, secret: Buffer): Promise<boolean> {
  const stranger = d.clients.device('phone');
  const nonce = stranger.nonce();
  const { body } = await stranger.raw('POST', '/pair/successor', { nonce }, { unsigned: true });
  const { daemonKeyHash } = JSON.parse(d.host.port('pairing').begin().qr) as { daemonKeyHash: string };
  return (body['proofs'] as string[]).includes(successorProof(secret, { nonce, daemonKeyHash }));
}

/** The same numbers stand in `WireTests.swift` of the app. */
test('successor.vector: the app and the daemon work out the same proof', () => {
  assert.equal(
    successorProof(Buffer.alloc(32, 7), { nonce: 'bm9uY2U', daemonKeyHash: 'ab12' }),
    'rgdlNDAjzXQpEpQQtJVd6begug9dYdfQHxAGMDnxhTI',
  );
});

test('successor.real_restore: only the phone of the backup is proven to, and it gets its place back', async (t) => {
  let [known, stolen, late] = [Buffer.alloc(0), Buffer.alloc(0), Buffer.alloc(0)];
  const old = await usedDaemon(t, {
    async before(d, other) {
      known = await gives(d.phone);
      stolen = await gives(other);
      assert.equal(await proves(d, known), false, 'nothing was restored yet');
    },
    async made(d) {
      const phone = await d.clients.device('phone').pair(d.host.port('pairing').begin().qr);
      late = await gives(phone);
    },
  });
  const d = await onNewMac(t, newMac(t, old), [says('Here I am.')]);
  assert.equal(await proves(d, known), true);
  assert.equal(await proves(d, late), false, 'it was paired after the backup');
  assert.equal(await proves(d, stolen), false, 'the owner had ended it');

  const phone = await pairAgain(d, old.d.phone);
  assert.notEqual(phone.id, old.d.phone.id);
  assert.equal(await proves(d, known), false, 'it is back, so there is nothing to prove');
  await gives(phone);
});
