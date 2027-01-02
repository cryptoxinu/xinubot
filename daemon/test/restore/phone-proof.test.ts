import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { type TestContext, test } from 'node:test';
import { linkKeyOf, linkSecretOfCode } from '@xinu/proto/keys';
import { successorProof } from '@xinu/proto/signing';
import { systemClock } from '../../src/clock.ts';
import { HOST_LINK, LinkWay } from '../support/link-way.ts';
import { newMac } from '../support/new-mac.ts';
import { ScriptedClients, type ScriptedDevice, until } from '../support/scripted-client.ts';
import { onNewMac, pairAgain, says, usedDaemon } from '../support/used-daemon.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';

/** What the app does: it keeps 32 random bytes with its keys and gives them once after its pairing. */
async function gives(phone: ScriptedDevice): Promise<Buffer> {
  const secret = randomBytes(32);
  await phone.change('POST', '/devices/continuity', { secret: secret.toString('base64url') });
  return secret;
}

/** Whether the daemon behind this code proves the secret, before the phone has said anything about itself. */
async function proves(
  d: WholeDaemon,
  secret: Buffer,
  stranger = d.clients.device('phone'),
): Promise<boolean> {
  const nonce = stranger.nonce();
  const { body } = await stranger.raw('POST', '/pair/successor', { nonce }, { unsigned: true });
  const { daemonKeyHash } = JSON.parse(d.host.port('pairing').begin().qr) as { daemonKeyHash: string };
  assert.ok(Array.isArray(body['proofs']), JSON.stringify(body));
  return (body['proofs'] as string[]).includes(successorProof(secret, { nonce, daemonKeyHash }));
}

/** A phone that has scanned a code of the link, and comes in with nothing but the key of that code. */
async function byLink(t: TestContext, d: WholeDaemon): Promise<ScriptedDevice> {
  const way = new LinkWay(t, d.root, () => d.mac);
  const { code } = d.host.port('pairing').begin(HOST_LINK);
  const key = linkKeyOf(linkSecretOfCode(Buffer.from(code, 'base64url')));
  await until(() => d.mac.admitted?.code === key, 'the key of the code on the list');
  const { port } = await way.dial(key);
  return new ScriptedClients(t, { clock: systemClock, named: 'xinu', port }).device('phone');
}

/** The same numbers stand in `WireTests.swift` of the app. */
test('successor.vector: the app and the daemon work out the same proof', () => {
  assert.equal(
    successorProof(Buffer.alloc(32, 7), { nonce: 'bm9uY2U', daemonKeyHash: 'ab12' }),
    'rgdlNDAjzXQpEpQQtJVd6begug9dYdfQHxAGMDnxhTI',
  );
});

test('successor.real_restore: only the phone of the backup is proven to, and it gets its place back', async (t) => {
  let known: Buffer = Buffer.alloc(0);
  let [stolen, late] = [known, known];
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
  assert.equal(await proves(d, known, await byLink(t, d)), true, 'over the link too');
  assert.equal(await proves(d, late), false, 'it was paired after the backup');
  assert.equal(await proves(d, stolen), false, 'the owner had ended it');

  const phone = await pairAgain(d, old.d.phone);
  assert.notEqual(phone.id, old.d.phone.id);
  assert.equal(await proves(d, known), false, 'it is back, so there is nothing to prove');
  await gives(phone);
});
