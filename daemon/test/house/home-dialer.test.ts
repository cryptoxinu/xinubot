import assert from 'node:assert/strict';
import { Socket, createSocket } from 'node:dgram';
import { type TestContext, test } from 'node:test';
import { XinuError } from '../../src/errors.ts';
import { type Home, NOWHERE } from '../../src/house/local/address.ts';
import { homeDialer } from '../../src/house/local/home-dialer.ts';
import type { Place } from '../../src/house/local/home-news.ts';
import { WaysOut } from '../../src/house/local/ways-out.ts';
import type { Datagram, DatagramSocket, MatterDialer } from '../../src/house/ports.ts';
import { until } from '../support/scripted-client.ts';
import { lines } from './support/program.ts';

const refused = (e: unknown): boolean => e instanceof XinuError && e.code === 'house_refused';
const ONE = new Uint8Array([1]);
const HOME: Home = {
  prefixes: ['192.0.2.0/24', 'fd12:3456:789a:1::/64'],
  interface: 'en7',
  routes: [{ prefix: 'fd42:1:2:3::/64', router: 'fe80::1%en7', until: 1_000 }],
};
const ROUTER = '192.0.2.1';
const THREAD = 'fd42:1:2:3::5';

/** The dialer on this computer. Nothing leaves it: what would be sent is written down in `sent`. */
function made(t: TestContext, o: { place?: Partial<Place>; home?: Home } = {}) {
  const now = { home: o.home ?? HOME, ran: 0, ways: [ROUTER, 'fe80::1%en7'] as readonly string[] | null };
  const ways: Pick<WaysOut, 'isOne'> = {
    isOne(address) {
      const w = new WaysOut();
      w.hear({ waysOut: now.ways });
      return w.isOne(address);
    },
  };
  const [sent, broken]: [string[], unknown[]] = [[], []];
  t.mock.method(Socket.prototype, 'send', (...a: unknown[]) => {
    const [, port, address, done] = a as [Uint8Array, number, string, (e: null) => void];
    sent.push(`${address} ${port}`);
    done(null);
  });
  const dialer = homeDialer({
    ...{ log: lines(), clock: { elapsed: () => now.ran }, home: () => now.home, ways },
    place: { interface: 'en7', v4: '127.0.0.1', v6: 'fe80::9%en7', ...o.place },
    broken: (e) => void broken.push(e),
  });
  const open = async (...a: Parameters<MatterDialer['udp']>): Promise<DatagramSocket> => {
    const s = await dialer.udp(...a);
    t.after(() => s.close());
    return s;
  };
  return { now, sent, broken, dialer, open };
}

test('house.home_dialer: each datagram goes to the home as it is now, and nowhere without one', async (t) => {
  const { now, sent, open } = made(t);
  const [older, newer] = [await open('home'), await open('home', { family: 6 })];
  const to = (address: string, port = 5540) => ({ address, port });
  await older.send(ONE, to('192.0.2.7'));
  await newer.send(ONE, to('fe80::7%en7'));
  await newer.send(ONE, to('fd12:3456:789a:1::7'));
  assert.deepEqual(sent, ['192.0.2.7 5540', 'fe80::7%en7 5540', 'fd12:3456:789a:1::7 5540']);
  sent.length = 0;

  for (const [s, address] of [
    ...[[older, '198.51.100.7'] as const, [older, '127.0.0.1'] as const, [older, '224.0.0.251'] as const],
    // The other kind of address belongs to the other socket.
    ...[[older, 'fe80::7%en7'] as const, [newer, '192.0.2.7'] as const],
    ...[[newer, 'fe80::7%en1'] as const, [newer, '2001:db8::7'] as const, [newer, '::1'] as const],
    // Behind a router, for a driver that names no device.
    [newer, THREAD] as const,
  ])
    await assert.rejects(s.send(ONE, to(address)), refused, address);
  await assert.rejects(older.send(ONE, to('192.0.2.7', 0)), refused);
  await assert.rejects(older.send(ONE), refused);

  // The word of Xinu Host is over, or it says another network: the open sockets reach nothing of the old one.
  for (const home of [NOWHERE, { ...HOME, prefixes: ['203.0.113.0/24'], interface: 'en8' }]) {
    now.home = home;
    await assert.rejects(older.send(ONE, to('192.0.2.7')), refused);
    await assert.rejects(newer.send(ONE, to('fe80::7%en7')), refused);
  }
  assert.deepEqual(sent, []);
});

test('house.home_dialer: behind a router of the home only what a device gave is reached, for as long as the route holds', async (t) => {
  const { now, sent, open } = made(t);
  const s = await open('home', { family: 6, given: (a, port) => a === THREAD && port === 5540 });
  await s.send(ONE, { address: THREAD, port: 5540 });
  assert.deepEqual(sent, [`${THREAD} 5540`]);
  await assert.rejects(s.send(ONE, { address: THREAD, port: 5541 }), refused);
  await assert.rejects(s.send(ONE, { address: 'fd42:1:2:3::6', port: 5540 }), refused);
  now.ran = 1_000;
  await assert.rejects(s.send(ONE, { address: THREAD, port: 5540 }), refused);
  now.ran = 0;
  now.home = { ...HOME, routes: [] };
  await assert.rejects(s.send(ONE, { address: THREAD, port: 5540 }), refused);
  assert.equal(sent.length, 1);
});

test('house.home_dialer: a router is refused, an address of this Mac is refused, and while the routers are not known everyone is', async (t) => {
  const { now, sent, dialer, open } = made(t, {
    home: { ...HOME, own: ['192.0.2.9', 'fd12:3456:789a:1::7', 'fe80::a%en1'] },
  });
  // A stranger may have announced a Matter device at any of these. Our own say is asked for by none of them here.
  const [older, newer] = [
    await open('home', { given: () => false }),
    await open('home', { family: 6, given: () => false }),
  ];
  const no = async (s: DatagramSocket, address: string, port = 5540): Promise<void> => {
    await assert.rejects(s.send(ONE, { address, port }), refused, address);
    if (now.ways !== null) assert.equal(dialer.isNear(address), false, address);
  };
  await no(older, ROUTER);
  for (const address of ['fe80::1%en7', 'fe80:0::1%en7']) await no(newer, address);
  await no(older, '192.0.2.9');
  for (const address of ['fd12:3456:789a:1::7', 'fe80::9%en7']) await no(newer, address);
  await older.send(ONE, { address: '192.0.2.7', port: 5540 });
  assert.deepEqual(sent, ['192.0.2.7 5540']);
  assert.equal(dialer.isNear('192.0.2.7'), true);

  // The home has another router now, and the open socket knows it.
  now.ways = ['192.0.2.7'];
  await no(older, '192.0.2.7');
  await older.send(ONE, { address: ROUTER, port: 5540 });
  now.ways = null;
  for (const address of [ROUTER, '192.0.2.7', '192.0.2.8']) await no(older, address);
  await no(newer, 'fe80::7%en7');
  assert.equal(sent.length, 2);
});

test('house.home_dialer: a router that is a device of the owner is reached as one, at the port of Matter alone', async (t) => {
  const { sent, open } = made(t);
  const [mine, other] = [
    await open('home', { given: (a) => a === ROUTER }),
    // Another driver has no list of devices, and so no exception.
    await open('home'),
  ];
  await mine.send(ONE, { address: ROUTER, port: 5540 });
  assert.deepEqual(sent, [`${ROUTER} 5540`]);
  for (const port of [53, 80, 1900, 5353, 5541])
    await assert.rejects(mine.send(ONE, { address: ROUTER, port }), refused, String(port));
  await assert.rejects(other.send(ONE, { address: ROUTER, port: 5540 }), refused);
});

test('house.home_dialer: the group is asked on the interface of the home alone, and not when there is no home', async (t) => {
  const joined: unknown[][] = [];
  for (const name of ['addMembership', 'setMulticastInterface'] as const)
    t.mock.method(Socket.prototype, name, (...a: unknown[]) => void joined.push([name, ...a]));
  const { now, sent, open } = made(t);
  const [older, newer] = [await open('mdns', { family: 4 }), await open('mdns', { family: 6 })];
  assert.deepEqual(joined, [
    ['addMembership', '224.0.0.251', '127.0.0.1'],
    ['setMulticastInterface', '127.0.0.1'],
    ['addMembership', 'ff02::fb', '::%en7'],
    ['setMulticastInterface', '::%en7'],
  ]);
  await older.send(ONE);
  await newer.send(ONE);
  assert.deepEqual(sent, ['224.0.0.251 5353', 'ff02::fb%en7 5353']);
  await assert.rejects(older.send(ONE, { address: '198.51.100.7', port: 5353 }), refused);
  for (const home of [NOWHERE, { ...HOME, interface: 'en8' }]) {
    now.home = home;
    await assert.rejects(older.send(ONE), refused);
    await assert.rejects(newer.send(ONE), refused);
  }
  assert.equal(sent.length, 2);
});

test('house.home_dialer: what comes from outside the home is not read', async (t) => {
  const { now, open } = made(t, { home: { prefixes: ['127.0.0.0/8'], interface: 'en7' } });
  t.mock.restoreAll();
  const s = await open('home');
  const heard: Datagram[] = [];
  s.onDatagram((d) => void heard.push(d));
  const other = createSocket('udp4');
  t.after(() => void other.close());
  const say = (text: string): Promise<void> =>
    new Promise((resolve) => other.send(text, s.port, '127.0.0.1', () => resolve()));
  await say('one');
  await until(() => heard.length === 1, 'a word from the home');
  const inHome = now.home;
  now.home = NOWHERE;
  await say('two');
  // It has arrived by the time that the one after it has.
  const arrived = createSocket('udp4');
  t.after(() => void arrived.close());
  await new Promise<void>((resolve) => arrived.bind(0, '127.0.0.1', resolve));
  const after = new Promise<void>((resolve) => arrived.once('message', () => resolve()));
  other.send('x', arrived.address().port, '127.0.0.1');
  await after;
  await new Promise((resolve) => setTimeout(resolve, 50));
  now.home = inHome;
  await say('three');
  await until(() => heard.length === 2, 'the home is known again');
  assert.deepEqual(
    heard.map((d) => Buffer.from(d.data).toString()),
    ['one', 'three'],
  );
});

test('house.home_dialer: a home without IPv6 has a socket for it that reaches nobody, and a lost address is said', async (t) => {
  const { sent, open, broken } = made(t, { place: { v6: null } });
  const s = await open('home', { family: 6 });
  for (const address of ['fe80::7%en7', '::1', 'fd12:3456:789a:1::7'])
    await assert.rejects(s.send(ONE, { address, port: 5540 }), refused);
  await (await open('mdns', { family: 6 })).send(ONE);
  assert.deepEqual([sent, broken], [[], []]);

  // Each has its own way to send. Node takes them back oldest first, and the second one would stay for the next test.
  t.mock.restoreAll();
  const taken = made(t);
  const first = await taken.open('home');
  await assert.rejects(taken.dialer.udp('home', { port: first.port }), { code: 'EADDRINUSE' });
  assert.deepEqual(taken.broken, [], 'another number helps');
  t.mock.restoreAll();
  const lost = made(t, { place: { v4: '192.0.2.9' } });
  await assert.rejects(lost.dialer.udp('home'), { code: 'EADDRNOTAVAIL' });
  assert.equal(lost.broken.length, 1);
});

test('house.home_dialer: a second spelling of a link-local address is none, for this Mac, a router or anybody', async (t) => {
  const { sent, dialer, open } = made(t, { home: { ...HOME, own: ['fe80::9%en7'] } });
  const s = await open('home', { family: 6 });
  for (const last of ['fe80:1::1', 'fe80:1::9', 'fe80:0:0:1::7', 'fe80:7::7', 'fe90::7', 'febf::1']) {
    const address = `${last}%en7`;
    await assert.rejects(s.send(ONE, { address, port: 5540 }), refused, address);
    assert.equal(dialer.isNear(address), false, address);
  }
  assert.deepEqual(sent, []);
  await s.send(ONE, { address: 'fe80::7%en7', port: 5540 });
  assert.equal(sent.length, 1);
});

test('house.home_dialer: a group that cannot be joined ends no program, for the other one may be heard', async (t) => {
  let code = 'EHOSTUNREACH';
  t.mock.method(Socket.prototype, 'addMembership', () => {
    throw Object.assign(new Error('no way'), { code });
  });
  const { dialer, broken } = made(t);
  for (const family of [4, 6] as const) await assert.rejects(dialer.udp('mdns', { family }), { code });
  assert.deepEqual(broken, []);
  // An address that this Mac has lost is another thing: the program starts again with the one of now.
  code = 'EADDRNOTAVAIL';
  await assert.rejects(dialer.udp('mdns', { family: 4 }), { code });
  assert.equal(broken.length, 1);
});

test('house.home_dialer: while the routers are not known the groups are asked nothing either', async (t) => {
  for (const name of ['addMembership', 'setMulticastInterface'] as const)
    t.mock.method(Socket.prototype, name, () => undefined);
  const { now, sent, open } = made(t, { home: { prefixes: ['127.0.0.0/8'], interface: 'en7' } });
  const groups = [await open('mdns', { family: 4 }), await open('mdns', { family: 6 })];
  now.ways = null;
  for (const g of groups) await assert.rejects(g.send(ONE), refused);
  assert.deepEqual(sent, []);
  now.ways = [ROUTER];
  for (const g of groups) await g.send(ONE);
  assert.equal(sent.length, 2);
});

test('house.home_dialer: while the routers are not known nothing is taken in', async (t) => {
  const { now, open } = made(t, { home: { prefixes: ['127.0.0.0/8'], interface: 'en7' } });
  t.mock.restoreAll();
  const s = await open('home');
  const heard: string[] = [];
  s.onDatagram((d) => void heard.push(Buffer.from(d.data).toString()));
  const other = createSocket('udp4');
  t.after(() => void other.close());
  const say = (text: string): Promise<void> =>
    new Promise((resolve) => other.send(text, s.port, '127.0.0.1', () => resolve()));
  now.ways = null;
  await say('one');
  await new Promise((resolve) => setTimeout(resolve, 100));
  now.ways = [ROUTER];
  await say('two');
  await until(() => heard.length > 0, 'a word');
  assert.deepEqual(heard, ['two']);
});
