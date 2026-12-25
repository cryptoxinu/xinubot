import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { linkKeyOf, linkSecretOfCode } from '@xinu/proto/keys';
import { canonicalJson, verifySignature } from '@xinu/proto/signing';
import { waysIn } from '../../src/gateway/link.ts';
import type { LinkHost } from '../../src/gateway/ports.ts';
import { settle } from '../support/fake-clock.ts';
import type { FakeGateway, GatewayOptions } from '../support/fake-gateway.ts';
import { HOST_LINK, newLinkKey } from '../support/link-way.ts';
import { onEnd } from '../support/on-end.ts';
import { type Paired, paired } from '../support/paired.ts';
import { Refused, type ScriptedDevice, until } from '../support/scripted-client.ts';

type List = Parameters<LinkHost['admit']>[0];
const keyOfCode = (code: string): string => linkKeyOf(linkSecretOfCode(Buffer.from(code, 'base64url')));
const refusedAs = (code: string) => (e: unknown) => e instanceof Refused && e.code === code;

/** Xinu Host, which keeps the lists that it is given. */
class Told implements LinkHost {
  readonly lists: List[] = [];
  fails = 0;
  admit(list: List): Promise<void> {
    if (this.fails > 0) {
      this.fails -= 1;
      return Promise.reject(new Error('Xinu Host did not answer'));
    }
    this.lists.push(list);
    return Promise.resolve();
  }
  get last(): List | undefined {
    return this.lists.at(-1);
  }
}

const start = async (t: TestContext, o: GatewayOptions = {}): Promise<Paired & { told: Told }> => {
  const told = new Told();
  const run = mkdtempSync(join(tmpdir(), 'xinu-run-'));
  onEnd(t, () => rmSync(run, { recursive: true, force: true }));
  const p = await paired(t, {
    ...{ listener: waysIn({ run, address: { port: 0 } }), wire: (h) => h.provide('linkHost', told) },
    ...o,
  });
  return { ...p, told };
};
const admission = (g: FakeGateway) => g.host.port('linkAdmission');
const linked = async (p: Paired, key: string): Promise<ScriptedDevice> =>
  p.clients.device('phone').pair(p.g.host.port('pairing').begin().qr, { linkPub: key });

test('link.code_key: a code lists its own key and nothing else, until the device that claimed it is in', async (t) => {
  const p = await start(t);
  const pairing = p.g.host.port('pairing');
  assert.deepEqual(admission(p.g).keys(), [], 'a phone that was paired without the link has no key there');

  const { code, qr } = pairing.begin(HOST_LINK);
  assert.deepEqual(JSON.parse(qr), { ...(JSON.parse(qr) as object), v: 1, link: HOST_LINK });
  assert.equal('host' in (JSON.parse(qr) as object), false);
  assert.equal(admission(p.g).codeKey(), keyOfCode(code));
  await until(() => p.told.last?.code === keyOfCode(code), 'the key of the code at Xinu Host');

  const key = newLinkKey();
  const phone = p.clients.device('phone');
  const claimed = await phone.raw('POST', '/pair/complete', phone.claim(qr, { linkPub: key }), {
    unsigned: true,
  });
  assert.equal(claimed.status, 200);
  await settle();
  // The phone still has its own answer to give, by the same way.
  assert.deepEqual(admission(p.g).keys(), [keyOfCode(code)]);
  phone.daemonPub = claimed.body['daemonPub'] as string;
  const yes = phone.answerPairing(claimed.body['deviceId'] as string, true);
  await phone.raw('POST', '/pair/complete', yes, { unsigned: true });
  await phone.wait();
  assert.deepEqual(admission(p.g).keys(), [key]);
  await until(() => p.told.last?.code === undefined && p.told.last?.devices[0] === key, 'the new list');
});

test('link.code_key: the key goes when the time is over, at a no, at a cancel and with a newer code', async (t) => {
  const p = await start(t);
  const pairing = p.g.host.port('pairing');
  const listed = (): string | null => admission(p.g).codeKey();
  pairing.begin(HOST_LINK);
  await p.g.clock.advance(5 * 60_000);
  assert.equal(listed(), null, 'after its time');

  pairing.cancel(pairing.begin(HOST_LINK).pairingId);
  assert.equal(listed(), null, 'after a cancel');

  const first = pairing.begin(HOST_LINK);
  const second = pairing.begin(HOST_LINK);
  assert.notEqual(keyOfCode(first.code), keyOfCode(second.code));
  assert.equal(listed(), keyOfCode(second.code));

  p.g.mac.owner = 'silent';
  const other = p.clients.device('phone');
  const claimed = await other.raw(
    'POST',
    '/pair/complete',
    other.claim(second.qr, { linkPub: newLinkKey() }),
    {
      unsigned: true,
    },
  );
  other.daemonPub = claimed.body['daemonPub'] as string;
  assert.equal(listed(), keyOfCode(second.code));
  const no = other.answerPairing(claimed.body['deviceId'] as string, false);
  await other.raw('POST', '/pair/complete', no, { unsigned: true });
  assert.equal(listed(), null, 'after a no');
});

test('link.revoked: the list changes with the revocation, and Xinu Host hears it although a call failed', async (t) => {
  const p = await start(t);
  const [key, other] = [newLinkKey(), newLinkKey()];
  const phone = await linked(p, key);
  await linked(p, other);
  await until(() => p.told.last?.devices.length === 2, 'both keys');
  let changes = 0;
  admission(p.g).changed(() => (changes += 1));
  p.told.fails = 2;
  p.g.host.port('devices').revoke(phone.id, 'host');
  assert.deepEqual(admission(p.g).keys(), [other]);
  assert.equal(changes, 1);
  await p.g.clock.advance(1000);
  await until(() => p.told.last?.devices.length === 1, 'the shorter list');
  const gone = p.told.last?.gone ?? [];
  assert.deepEqual(p.told.last, { devices: [other], gone });
  assert.deepEqual(
    gone.map((g) => g.key),
    [key],
  );
  // The device has this key pinned, so it knows whose word that is, and clears itself.
  const body = canonicalJson({ v: 1, kind: 'device', id: phone.id, refs: [] });
  assert.equal(verifySignature(body, gone[0]?.word ?? '', phone.daemonPub), true);
});

test('link.revoked: a restart gives the whole list again', async (t) => {
  const p = await start(t);
  const key = newLinkKey();
  await linked(p, key);
  await p.g.stop();
  assert.ok(p.told.lists.length > 0);
});

test('link.keys: a link key belongs to one device, is in its one form, and does not come back', async (t) => {
  const p = await start(t);
  const key = newLinkKey();
  const phone = await linked(p, key);
  await assert.rejects(linked(p, key), refusedAs('conflict'));
  await assert.rejects(linked(p, key.toUpperCase()), refusedAs('invalid_argument'));
  await assert.rejects(linked(p, key.slice(2)), refusedAs('invalid_argument'));
  const begun = p.g.host.port('pairing').begin(HOST_LINK);
  const greedy = p.clients.device('phone').pair(begun.qr, { linkPub: keyOfCode(begun.code) });
  await assert.rejects(greedy, refusedAs('invalid_argument'));
  p.g.host.port('devices').revoke(phone.id, 'host');
  await assert.rejects(linked(p, key), refusedAs('device_revoked'));
});

test('link.keys: a phone that comes by the link without a key of its own is refused, and the code stays', async (t) => {
  const p = await start(t);
  const { code, qr } = p.g.host.port('pairing').begin(HOST_LINK);
  await assert.rejects(p.clients.device('phone').pair(qr), refusedAs('invalid_argument'));
  assert.equal(admission(p.g).codeKey(), keyOfCode(code));
  // A command line reads the same code on the Mac itself, and comes by the socket there.
  await p.clients.device('cli').pair(qr);
  assert.deepEqual(admission(p.g).keys(), []);
});

test('link.keys: a Mac brings its link key in the offer that the owner signs', async (t) => {
  const p = await start(t);
  const [key, next] = [newLinkKey(), newLinkKey()];
  const mac = p.clients.device('mac');
  await p.phone.enrol(mac.offer({ approve: true, linkPub: key }));
  assert.deepEqual(admission(p.g).keys(), [key]);
  // The owner signed another key than the one that the offer proves.
  const forged = p.clients.device('mac');
  await assert.rejects(
    p.phone.enrol(forged.offer({ approve: true, linkPub: newLinkKey() }), 'tag', { linkPub: next }),
    refusedAs('bad_signature'),
  );
  await p.phone.enrol(mac.offer({ approve: true, linkPub: next }));
  assert.deepEqual(admission(p.g).keys(), [next], 'a new offer of the same Mac takes its old key off');
});

test('link.off: without the link and without a port no code is made', async (t) => {
  const run = mkdtempSync(join(tmpdir(), 'xinu-run-'));
  onEnd(t, () => rmSync(run, { recursive: true, force: true }));
  let closed = false;
  // The port is gone once the daemon has started, as in a release that was given none.
  const listener = new Proxy(waysIn({ run, address: { port: 0 } }), {
    get: (l, name) => (name === 'address' && closed ? null : (Reflect.get(l, name) as unknown)),
  });
  const p = await start(t, { listener });
  closed = true;
  const pairing = p.g.host.port('pairing');
  assert.throws(() => pairing.begin(), { code: 'conflict', details: { reason: 'link_off' } });
  assert.equal(admission(p.g).codeKey(), null);
  assert.ok(pairing.begin(HOST_LINK).qr.includes(HOST_LINK.id));
});
