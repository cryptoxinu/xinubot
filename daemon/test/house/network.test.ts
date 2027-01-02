import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { ARecord, AAAARecord, DnsCodec, DnsMessageType, SrvRecord } from '@matter/general';
import { Given } from '../../src/house/local/matter/given.ts';
import { HouseNetwork, nearAlone } from '../../src/house/local/matter/network.ts';
import type { MatterDialer } from '../../src/house/ports.ts';
import { type Running, runningHouse } from './support/program.ts';

/** Longer than the library waits before it gives up the one address and takes the next. */
const SOON_MS = 8_000;

test('house.network: a device that gives a link-local address alone is reached through the interface of the home', async (t) => {
  const r = await runningHouse(t, {
    plays: { home: () => ({ prefixes: [], interface: 'en7' }), behind: new Map([['fe80::5%en7', '::1']]) },
  });
  const lamp = await r.house.lamp('Lamp', { at: 'fe80::5' });
  const began = performance.now();
  const { devices } = await r.ask('pair', { proof: { code: lamp.code } });
  const tookMs = Math.round(performance.now() - began);
  t.diagnostic(`${tookMs} ms`);
  assert.equal(lamp.controllers, 1);
  assert.equal(devices.length, 1);
  assert.ok(tookMs < SOON_MS, `${tookMs} ms`);
  // Nothing was tried under a name that the system does not know.
  assert.ok(!r.log.said.some((l) => l.includes('house.dial_refused')));
});

/** The home of this computer without the newer kind of address. */
const olderHome = (t: TestContext): Promise<Running> =>
  runningHouse(t, { dialer: (d) => ({ ...d, own: () => ['127.0.0.1'] }) });

test('house.network: a home where IPv6 is turned off adds a device all the same', async (t) => {
  const r = await olderHome(t);
  const lamp = await r.house.lamp('Lamp');
  assert.equal((await r.ask('pair', { proof: { code: lamp.code } })).devices.length, 1);
  assert.equal(lamp.controllers, 1);
});

test('house.network: a home where IPv6 is turned off does not wait at the address that every device gives in it', async (t) => {
  const r = await olderHome(t);
  const lamp = await r.house.lamp('Lamp', { beside: 'fe80::5' });
  const began = performance.now();
  await r.ask('pair', { proof: { code: lamp.code } });
  const tookMs = Math.round(performance.now() - began);
  t.diagnostic(`${tookMs} ms`);
  assert.equal(lamp.controllers, 1);
  assert.ok(tookMs < SOON_MS, `${tookMs} ms`);
});

test('house.network: a device that gives a global address first is added without waiting at it', async (t) => {
  const r = await runningHouse(t);
  const lamp = await r.house.lamp('Lamp', { beside: '2001:db8::5' });
  const began = performance.now();
  await r.ask('pair', { proof: { code: lamp.code } });
  const tookMs = Math.round(performance.now() - began);
  t.diagnostic(`${tookMs} ms`);
  assert.equal(lamp.controllers, 1);
  assert.ok(tookMs < SOON_MS, `${tookMs} ms`);
  assert.ok(!r.log.said.some((l) => l.includes('house.dial_refused')));
});

test('house.network: of an announcement an address that is not near goes where the same name has one that is, and nothing else', () => {
  const srv = SrvRecord('one', { priority: 0, weight: 0, port: 5540, target: 'LAMP' });
  const said = DnsCodec.encode({
    messageType: DnsMessageType.Response,
    answers: [srv],
    additionalRecords: [
      AAAARecord('LAMP', '2001:db8::5'),
      AAAARecord('LAMP', 'fe80::5'),
      ARecord('lamp', '127.0.0.1'),
      AAAARecord('thread', 'fe80::6'),
    ],
  }) as Uint8Array;
  const heard = DnsCodec.decode(nearAlone(said, (a) => a === '127.0.0.1'));
  assert.deepEqual(heard?.answers[0]?.value, srv.value);
  assert.deepEqual(
    heard?.additionalRecords.map((r) => r.value as string),
    ['127.0.0.1', 'fe80::6'],
  );
  const junk = new Uint8Array([1, 2, 3]);
  assert.equal(
    nearAlone(junk, () => false),
    junk,
  );
  assert.equal(
    nearAlone(said, () => true),
    said,
    'with every address near it stays as it came',
  );
});

test('house.network: Matter goes on with one of the two groups, and not with none', async () => {
  const deaf = new Set<4 | 6>();
  const dialer: MatterDialer = {
    own: () => ['192.0.2.9', 'fe80::9%en7'],
    interface: () => 'en7',
    isNear: () => true,
    udp: (_, { family = 4 } = {}) =>
      deaf.has(family)
        ? Promise.reject(new Error('not joined'))
        : Promise.resolve({
            ...{ port: 5353, family, send: () => Promise.resolve(), close: () => Promise.resolve() },
            onDatagram: () => () => undefined,
          }),
  };
  const opens = async (net: HouseNetwork, type: 'udp4' | 'udp6'): Promise<void> => {
    await (await net.createUdpSocket({ type, listeningPort: 5353 })).close();
  };
  for (const [one, other] of [
    ['udp4', 'udp6'],
    ['udp6', 'udp4'],
  ] as const) {
    deaf.clear();
    deaf.add(one === 'udp4' ? 4 : 6);
    const net = new HouseNetwork(dialer, new Given());
    await opens(net, one);
    await opens(net, other);
    deaf.add(4).add(6);
    const none = new HouseNetwork(dialer, new Given());
    await opens(none, one);
    await assert.rejects(opens(none, other));
  }
});
