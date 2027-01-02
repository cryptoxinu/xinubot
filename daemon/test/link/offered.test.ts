import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, PairingOffer } from '@xinu/proto';
import { systemClock } from '../../src/clock.ts';
import { XinuError } from '../../src/errors.ts';
import { UNREACHABLE } from '../../src/gateway/offered.ts';
import { HOST_LINK, LinkWay, newLinkKey } from '../support/link-way.ts';
import type { Paired } from '../support/paired.ts';
import { Refused, ScriptedClients, type ScriptedDevice, until } from '../support/scripted-client.ts';
import { type Told, toldGateway } from '../support/told.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

type Start = Paired & { told: Told };
const macOf = (p: Start): ScriptedDevice => {
  const mac = p.clients.device('mac');
  mac.daemonPub = p.g.identity.publicKey;
  return mac;
};
const offerOf = (mac: ScriptedDevice, id: string, o: Parameters<ScriptedDevice['offer']>[0] = {}) =>
  mac.offer({ approve: true, link: { id, relays: HOST_LINK.relays }, ...o });
const devices = (p: Start): number => p.g.rows("SELECT id FROM devices WHERE state = 'enrolled'").length;
/** No list that Xinu Host was ever given had a key to dial, and it was told to dial nobody. */
const nobodyWasDialled = (p: Start, why: string): void => {
  assert.deepEqual(p.told.dialled, [], why);
  assert.ok(
    p.told.lists.every((l) => l.offered === undefined),
    why,
  );
};

void test('link.offered_mac: the host dials a new Mac once, tells it the way, and lets go of its key', async (t) => {
  const p = await toldGateway(t);
  const mac = macOf(p);
  const key = newLinkKey();
  const offer = offerOf(mac, key);
  p.told.reaches = async () => {
    // Xinu Host has the key before it is told to dial, and nobody can call by it.
    assert.deepEqual([p.told.last?.offered, p.told.last?.devices], [[key], []]);
    assert.deepEqual(p.g.host.port('linkAdmission').keys(), []);
    const s = await mac.status();
    assert.deepEqual([s.status, s.body['code']], [409, 'pairing_pending'], 'before it is in');
    return { link: HOST_LINK };
  };
  await p.phone.enrol(offer, 'the-tag');
  assert.deepEqual(p.told.dialled, [offer.offerId]);
  await mac.wait();
  assert.deepEqual([mac.hostTag, mac.link], ['the-tag', HOST_LINK]);
  await mac.wait();
  assert.deepEqual(mac.link, HOST_LINK, 'still there when an answer was lost');

  await p.g.clock.advance(5000);
  await until(() => p.told.last?.offered === undefined, 'the end of the way for its answer');
  assert.deepEqual(p.told.last, { devices: [key] });
  await mac.wait();
  assert.equal(mac.link, undefined);
  assert.equal(p.told.dialled.length, 1);
});

void test('link.offered_mac: its first call by its own key ends the way at once', async (t) => {
  const p = await toldGateway(t);
  const mac = macOf(p);
  await p.phone.enrol(offerOf(mac, newLinkKey()));
  await mac.wait();
  assert.equal(p.told.last?.offered?.length, 1);
  await mac.call('GET', '/inbox');
  await until(() => p.told.last?.offered === undefined, 'the shorter list');
});

void test('link.offered_mac: an offer that no approving device signed, or that is over, dials nobody', async (t) => {
  const p = await toldGateway(t);
  const mac = macOf(p);
  const now = p.g.clock.now();
  const signedWith = (o: PairingOffer): Promise<JsonObject> =>
    p.phone.change('POST', '/devices/enrol', {
      ...{ hostTag: 'tag', proof: o.proof },
      owner: p.phone.own(
        { ...(JSON.parse(p.phone.ownDevice(o).body) as { kind: 'device' }) },
        p.phone.sign,
      ) as unknown as JsonObject,
    });
  await assert.rejects(signedWith(offerOf(mac, newLinkKey())), { code: 'bad_signature' });
  nobodyWasDialled(p, 'signed by no approval key');

  await assert.rejects(p.phone.enrol(offerOf(mac, newLinkKey(), { issuedAt: now - 121_000 })), {
    code: 'approval_expired',
  });
  nobodyWasDialled(p, 'an offer that has run out');

  const other = { link: { id: newLinkKey(), relays: [] } };
  await assert.rejects(p.phone.enrol(offerOf(mac, newLinkKey()), 'tag', other), { code: 'bad_signature' });
  nobodyWasDialled(p, 'the owner signed another place');

  await assert.rejects(p.phone.enrol(offerOf(mac, 'no key')), { code: 'invalid_argument' });
  nobodyWasDialled(p, 'no link key');

  assert.equal(devices(p), 1);
});

void test('link.offered_mac: what Xinu Host does not take is a no, and leaves no way open', async (t) => {
  const p = await toldGateway(t);
  const mac = macOf(p);
  const refused = async (): Promise<void> => {
    await assert.rejects(p.phone.enrol(offerOf(mac, newLinkKey())), { code: 'policy_blocked' });
    await until(() => p.told.last?.offered === undefined, 'the shorter list');
    assert.equal(devices(p), 1);
  };
  p.told.reaches = () => Promise.reject(new XinuError('bad_signature', 'not signed'));
  await refused();
  assert.deepEqual(p.g.mac.enrolled, [], 'it said so before it dialled');
  p.told.reaches = () => Promise.resolve({ link: HOST_LINK });
  p.g.mac.helper = 'no';
  await refused();
});

void test('link.offered_mac: a Mac that cannot be reached is not in, and no key of it stays', async (t) => {
  const p = await toldGateway(t);
  const mac = macOf(p);
  const nobody = async (name: string, enrolled: Promise<JsonObject>): Promise<void> => {
    await assert.rejects(
      enrolled,
      (e) => e instanceof Refused && e.code === 'unreachable' && e.answer.body['message'] === UNREACHABLE,
      name,
    );
    await until(() => p.told.last?.offered === undefined, `the shorter list: ${name}`);
    assert.equal(devices(p), 1, name);
    // What Xinu Host has once stored and taken back is revoked there, and the Mac shows its next code with the same keys.
    assert.deepEqual([p.g.mac.enrolled, p.g.mac.calls], [[], []], name);
  };
  p.told.reaches = () => Promise.resolve({});
  await nobody('nobody answers', p.phone.enrol(offerOf(mac, newLinkKey())));
  p.told.reaches = () => Promise.reject(new Error('Xinu Host broke'));
  await nobody('Xinu Host fails', p.phone.enrol(offerOf(mac, newLinkKey())));

  p.told.reaches = () => new Promise(() => undefined);
  const silent = p.phone.enrol(offerOf(mac, newLinkKey()));
  silent.catch(() => undefined);
  await until(() => p.told.dialled.length === 3, 'the third call');
  await p.g.clock.advance(15_000);
  await nobody('Xinu Host says nothing', silent);

  // A new code, on the same network this time.
  p.told.reaches = () => Promise.resolve({ link: HOST_LINK });
  await p.phone.enrol(offerOf(mac, newLinkKey()));
  assert.equal(devices(p), 2);
});

void test('link.offered_mac: a Mac that is let in once more calls by its old key while its new one is dialled', async (t) => {
  const p = await toldGateway(t);
  const mac = macOf(p);
  await p.phone.enrol(offerOf(mac, newLinkKey()));
  await mac.wait();
  await mac.call('GET', '/inbox');
  await until(() => p.told.last?.offered === undefined, 'the shorter list');

  const key = newLinkKey();
  p.told.reaches = async () => {
    await mac.call('GET', '/inbox');
    return { link: HOST_LINK };
  };
  p.g.mac.meanwhile = async () => {
    assert.equal((await mac.status()).body['link'], undefined, 'the way comes with the tag, not before');
    await p.g.clock.advance(5000);
  };
  await p.phone.enrol(offerOf(mac, key), 'the-new-tag');
  assert.deepEqual(p.told.last?.offered, [key]);
  await mac.wait();
  assert.deepEqual([mac.hostTag, mac.link], ['the-new-tag', HOST_LINK]);
});

/** One that stands here already, has called, and shows a new code. */
const knownMac = async (p: Start): Promise<ScriptedDevice> => {
  const mac = macOf(p);
  await p.phone.enrol(offerOf(mac, newLinkKey()));
  await mac.wait();
  await mac.call('GET', '/inbox');
  await until(() => p.told.last?.offered === undefined, 'the shorter list');
  return mac;
};
/** Two codes of a new Mac have no device id in common, only its keys. What Xinu Host takes back there is refused for good. */
const either = [
  ['a known Mac', knownMac],
  ['a new Mac', macOf],
] as const;

for (const [which, comes] of either)
  void test(`link.offered_mac: the newest code of ${which} counts, also when the call to an older one ends late`, async (t) => {
    const p = await toldGateway(t);
    const mac = await comes(p);
    const [dialled, stored] = [p.told.dialled.length, p.g.mac.enrolled.length];
    const answers = [0, 1].map(() => Promise.withResolvers<{ link: typeof HOST_LINK }>());
    const [first, second] = answers;
    const left = [...answers];
    p.told.reaches = () => left.shift()?.promise ?? Promise.resolve({});
    const older = p.phone.enrol(offerOf(mac, newLinkKey()), 'older');
    older.catch(() => undefined);
    await until(() => p.told.dialled.length === dialled + 1, 'the call to the older one');
    const key = newLinkKey();
    const newer = p.phone.enrol(offerOf(mac, key), 'newer');
    newer.catch(() => undefined);
    await until(() => p.told.dialled.length === dialled + 2, 'the call to the newer one');

    first?.resolve({ link: HOST_LINK });
    await assert.rejects(older, { code: 'conflict' });
    assert.deepEqual(p.told.last?.offered, [key], 'the way of the newer one stays');
    second?.resolve({ link: HOST_LINK });
    await newer;
    assert.deepEqual(
      [p.g.mac.enrolled.length, p.g.mac.calls],
      [stored + 1, []],
      'the older one never came to Xinu Host',
    );
    await mac.wait();
    assert.deepEqual([mac.hostTag, mac.link], ['newer', HOST_LINK]);

    p.told.reaches = () => Promise.resolve({ link: HOST_LINK });
    await p.phone.enrol(offerOf(mac, newLinkKey()), 'one more');
    await mac.wait();
    assert.deepEqual([mac.hostTag, devices(p)], ['one more', 2]);
    assert.ok(!p.g.mac.calls.some((c) => c.startsWith('forget')));
  });

for (const [which, comes] of either)
  void test(`link.offered_mac: while Xinu Host stores ${which} another code of it is refused, undoes nothing, and stays good`, async (t) => {
    const p = await toldGateway(t);
    const mac = await comes(p);
    const before = p.g.mac.enrolled.length;
    const stored = Promise.withResolvers<void>();
    p.g.mac.meanwhile = () => stored.promise;
    const first = p.phone.enrol(offerOf(mac, newLinkKey()), 'first');
    first.catch(() => undefined);
    await until(() => p.g.mac.enrolled.length === before + 1, 'Xinu Host at work');
    const next = offerOf(mac, newLinkKey());
    await assert.rejects(p.phone.enrol(next, 'next'), { code: 'conflict' });
    stored.resolve();
    await first;
    assert.deepEqual(p.g.mac.calls, []);
    await mac.wait();
    assert.deepEqual([mac.hostTag, mac.link], ['first', HOST_LINK]);

    p.g.mac.meanwhile = () => undefined;
    await p.phone.enrol(next, 'next');
    await mac.wait();
    assert.equal(mac.hostTag, 'next');
    await mac.call('GET', '/inbox');
    await until(() => p.g.mac.keys.get(mac.approve?.keyId ?? '') === 'active', 'its newest key');
  });

void test('link.offered_mac: after a lost answer the way comes with the tag of the new code, and not with the old one', async (t) => {
  const p = await toldGateway(t);
  const mac = macOf(p);
  const key = newLinkKey();
  await p.phone.enrol(offerOf(mac, key), 'the-old-tag');
  // It never heard that, and shows a new code with the same keys. It asks while Xinu Host is at work.
  p.g.mac.meanwhile = async () => {
    const s = await mac.status();
    assert.deepEqual([s.status, s.body['code']], [409, 'pairing_pending']);
    await p.g.clock.advance(5000);
  };
  await p.phone.enrol(offerOf(mac, key), 'the-new-tag');
  assert.deepEqual(p.told.last?.offered, [key], 'nothing has used up the way');
  await mac.wait();
  assert.deepEqual([mac.hostTag, mac.link], ['the-new-tag', HOST_LINK]);
});

void test('link.offered_mac: an offer lives as long as its answer needs, or it is not begun', async (t) => {
  const p = await toldGateway(t);
  const mac = macOf(p);
  const tooLate = (life: number): Promise<void> =>
    assert.rejects(p.phone.enrol(offerOf(mac, newLinkKey(), { life })), { code: 'approval_expired' });
  await tooLate(9000);
  nobodyWasDialled(p, 'nine seconds are left');
  p.told.reaches = async () => {
    await p.g.clock.advance(4000);
    return { link: HOST_LINK };
  };
  await tooLate(12_000);
  await until(() => p.told.last?.offered === undefined, 'the shorter list');
  // What Xinu Host has once stored and taken back is revoked there, and the Mac shows its next code with the same keys.
  assert.deepEqual([p.g.mac.enrolled, p.g.mac.calls, devices(p)], [[], [], 1]);

  p.told.reaches = () => Promise.resolve({ link: HOST_LINK });
  p.g.mac.meanwhile = () => p.g.clock.advance(14_000);
  await p.phone.enrol(offerOf(mac, newLinkKey(), { life: 20_000 }), 'just-in-time');
  await mac.wait();
  assert.deepEqual([mac.hostTag, mac.link], ['just-in-time', HOST_LINK]);
  // It gets no more time than leaves some for the answer.
  p.g.mac.meanwhile = () => p.g.clock.advance(16_000);
  await assert.rejects(p.phone.enrol(offerOf(macOf(p), newLinkKey(), { life: 20_000 })), { code: 'timeout' });
  assert.equal(devices(p), 2);
});

void test('link.offered_mac: a call that is over before Xinu Host has the list is not made later', async (t) => {
  const p = await toldGateway(t);
  const mac = macOf(p);
  const key = newLinkKey();
  const taken = Promise.withResolvers<void>();
  p.told.holds = taken.promise;
  const first = p.phone.enrol(offerOf(mac, key));
  first.catch(() => undefined);
  await until(() => p.g.clock.due.includes(15_000), 'the wait for the call');
  await p.g.clock.advance(15_000);
  await assert.rejects(first, { code: 'unreachable' });
  const next = offerOf(mac, key);
  const second = p.phone.enrol(next);
  second.catch(() => undefined);
  await until(() => p.g.clock.due.includes(15_000), 'the wait for the next call');
  p.told.holds = null;
  taken.resolve();
  await second;
  assert.deepEqual(p.told.dialled, [next.offerId]);
});

void test('link.offered_mac: where Xinu Host has no way to tell the owner hears its reason', async (t) => {
  const p = await toldGateway(t);
  const why = 'The connection for your devices is being set up.';
  p.told.reaches = () => Promise.reject(new XinuError('conflict', why));
  await assert.rejects(
    p.phone.enrol(offerOf(macOf(p), newLinkKey())),
    (e) => e instanceof Refused && e.code === 'conflict' && e.answer.body['message'] === why,
  );
  await until(() => p.told.last?.offered === undefined, 'the shorter list');
  assert.equal(devices(p), 1);
});

void test('link.offered_mac: the key goes when the offer runs out, and with the device', async (t) => {
  const p = await toldGateway(t);
  await p.phone.enrol(offerOf(macOf(p), newLinkKey()));
  assert.equal(p.told.last?.offered?.length, 1);
  await p.g.clock.advance(120_000);
  await until(() => p.told.last?.offered === undefined, 'after 120 seconds');

  // An answer near the end makes it no longer.
  const slow = macOf(p);
  await p.phone.enrol(offerOf(slow, newLinkKey()));
  await p.g.clock.advance(118_000);
  await slow.wait();
  await p.g.clock.advance(2000);
  await until(() => p.told.last?.offered === undefined, 'after 120 seconds, though it asked');

  const { deviceId } = await p.phone.enrol(offerOf(macOf(p), newLinkKey()));
  assert.equal(p.told.last?.offered?.length, 1);
  p.g.host.port('devices').revoke(deviceId as string, 'host');
  await until(() => p.told.last?.offered === undefined, 'after its removal');
});

void test('link.offered_mac: one that has called by its key is not dialled again, one that never got the answer is', async (t) => {
  const p = await toldGateway(t);
  const mac = macOf(p);
  const key = newLinkKey();
  await p.phone.enrol(offerOf(mac, key));
  await p.phone.enrol(offerOf(mac, key));
  assert.equal(p.told.dialled.length, 2);
  await mac.wait();
  await mac.call('GET', '/inbox');
  await p.phone.enrol(offerOf(mac, key));
  assert.equal(p.told.dialled.length, 2);
  await p.phone.enrol(offerOf(mac, newLinkKey()));
  assert.equal(p.told.dialled.length, 3, 'with another key');
});

void test('link.offered_mac: a Mac that could not be reached comes in with its next code and the same keys', async (t) => {
  const d = await wholeDaemon(t, []);
  const mac = d.clients.device('mac');
  mac.daemonPub = d.phone.daemonPub;
  const key = newLinkKey();
  await assert.rejects(d.phone.enrol(offerOf(mac, key)), { code: 'unreachable' });
  d.mac.reaches = () => HOST_LINK;
  await d.phone.enrol(offerOf(mac, key));
  await mac.wait();
  assert.deepEqual(mac.link, HOST_LINK);
});

void test('link.offered_mac: over the link the Mac reaches the pairing routes only, and then calls by itself', async (t) => {
  const d = await wholeDaemon(t, []);
  const way = new LinkWay(t, d.root, () => d.mac);
  const reached: string[] = [];
  d.mac.reaches = (key) => {
    reached.push(key);
    return HOST_LINK;
  };
  const at = { port: 0 };
  const mac = new ScriptedClients(t, {
    ...{ clock: systemClock, named: 'xinu' },
    get port() {
      return at.port;
    },
  }).device('mac');
  mac.daemonPub = d.phone.daemonPub;
  const key = newLinkKey();
  // A code that ends meanwhile does not take the way of the Mac with it.
  const pairing = d.host.port('pairing');
  const code = pairing.begin(HOST_LINK);
  await d.phone.enrol(offerOf(mac, key), 'the-tag');
  assert.deepEqual(reached, [key]);
  pairing.cancel(code.pairingId);

  at.port = (await way.dialled(key)).port;
  await mac.wait();
  assert.deepEqual([mac.hostTag, mac.link], ['the-tag', HOST_LINK]);
  const tried = await mac.raw('GET', '/inbox');
  assert.deepEqual([tried.status, tried.body['code']], [401, 'unauthenticated']);
  await assert.rejects(mac.connect());

  at.port = (await way.dial(key)).port;
  await mac.call('GET', '/inbox');
  await until(() => d.mac.admitted?.offered === undefined, 'the shorter list');
  at.port = (await way.dialled(key)).port;
  await assert.rejects(mac.status(), 'its way for pairing is gone');
  const log = d.lines.join('\n');
  for (const secret of [key, HOST_LINK.id, 'relay.example'])
    assert.ok(!log.includes(secret), 'a key or an address in the log');
});
