import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Environment } from '@matter/general';
import { type CommissionableDevice, ScannerSet } from '@matter/protocol';
import { XinuError } from '../../src/errors.ts';
import { type Home, type Route, isBehindHome } from '../../src/house/local/address.ts';
import { Given } from '../../src/house/local/matter/given.ts';
import {
  type DatagramSocket,
  FABRIC_SECRET,
  type IsGiven,
  type MatterDialer,
} from '../../src/house/ports.ts';
import { type Running, runningHouse } from './support/program.ts';

const fault = (why: string) => (e: unknown) => (e as { why?: string }).why === why;
const refused = (e: unknown): boolean => e instanceof XinuError && e.code === 'house_refused';

/** A device of the Thread network behind a border router, and what that router announces in the home. */
const THREAD = 'fd42:1:2:3::5';
/** One of the same network that no device gave. */
const BESIDE = 'fd42:1:2:3::6';
const ROUTE: Route = { prefix: 'fd42:1:2:3::/64', router: 'fe80::1%en7', until: Number.POSITIVE_INFINITY };
const home = (routes: readonly Route[]): Home => ({ prefixes: ['127.0.0.0/8'], interface: 'en7', routes });

test('house.thread: only a private network of 64 bits counts, from a neighbour on the interface of the home, while its word holds', () => {
  const is = (route: Partial<Route>, address = THREAD, on: Partial<Home> = {}): boolean =>
    isBehindHome(address, { ...home([{ ...ROUTE, ...route }]), ...on }, 1_000);
  assert.equal(is({}), true);
  assert.equal(is({ until: 1_001 }), true);
  assert.equal(is({}, 'FD42:1:2:3:0:0:0:5'), true);
  const not: [string, boolean][] = [
    ['its time is over', is({ until: 1_000 })],
    ['the router stands on another interface', is({ router: 'fe80::1%en1' })],
    ['nobody knows where the router stands', is({ router: 'fe80::1' })],
    ['the router is no neighbour', is({ router: 'fd42:1:2:9::1%en7' })],
    ['the home has no interface', is({}, THREAD, { interface: null })],
    ['wider', is({ prefix: 'fd42:1:2::/48' })],
    ['all that is private', is({ prefix: 'fc00::/7' })],
    ['narrower', is({ prefix: 'fd42:1:2:3::5/128' })],
    ['no size', is({ prefix: 'fd42:1:2:3::' })],
    ['a global one', is({ prefix: '2001:db8:0:1::/64' }, '2001:db8:0:1::5')],
    ['the way to everything', is({ prefix: '::/0' })],
    ['link-local', is({ prefix: 'fe80::/64' }, 'fe80::5')],
    ['the older kind', is({ prefix: '192.0.2.0/64' })],
    ['an address of the older kind', is({}, '192.0.2.5')],
    ['an address beside it', is({}, 'fd42:1:2:4::5')],
    ['an address with a zone', is({}, `${THREAD}%en7`)],
    ['no address', is({}, 'lamp')],
    ['no route', isBehindHome(THREAD, home([]), 0)],
  ];
  for (const [why, got] of not) assert.equal(got, false, why);
});

/** The library's list of what waits to be added, made up. */
function heard(devices: readonly { D: number; CM?: number; ip: string; port?: number }[]): Environment {
  const all = devices.map(({ D, CM = 1, ip, port = 5540 }, i): CommissionableDevice => ({
    ...{ D, CM, deviceIdentifier: `d${i}`, addresses: [{ type: 'udp', ip, port }] },
  }));
  const scanner = {
    getDiscoveredCommissionableDevices: (by: { longDiscriminator?: number; shortDiscriminator?: number }) =>
      all.filter((d) => d.D === by.longDiscriminator || d.D >> 8 === by.shortDiscriminator),
  };
  return { maybeGet: (what: unknown) => (what === ScannerSet ? [scanner] : undefined) } as never;
}

test('house.thread: while a device is added, what fits its code gives an address, a few of them, and only until it has ended', () => {
  const given = new Given();
  const crowd = Array.from({ length: 12 }, (_, i) => ({
    D: 0x100 + i,
    ip: `fd42:1:2:3::${(i + 1).toString(16)}`,
  }));
  given.from(
    heard([...crowd, { D: 0x200, ip: 'fd42:1:2:3::200' }, { D: 0x300, CM: 0, ip: 'fd42:1:2:3::300' }]),
  );
  const at = (n: number | string): boolean => given.has(`fd42:1:2:3::${n}`, 5540);

  assert.equal(at(1), false, 'nobody adds a device');
  const long = given.adding({ longDiscriminator: 0x101 });
  assert.deepEqual([at(1), at(2), at(200)], [false, true, false], 'the whole number names one');
  assert.equal(given.has('fd42:1:2:3::2', 5541), false, 'another port');
  long.end();
  assert.equal(at(2), false, 'it has ended');

  const short = given.adding({ shortDiscriminator: 1 });
  const tried = crowd.filter((_, i) => at((i + 1).toString(16)));
  assert.equal(tried.length, 8);
  assert.equal(at(1), true, 'what was tried stays');
  assert.equal(at('c'), false, 'and nothing comes to it');
  short.end();
  const shut = given.adding({ shortDiscriminator: 3 });
  assert.equal(at(300), false, 'it does not wait to be added');
  shut.end();
});

/** What the controller did at the socket for the newer kind of address, and the dialer as another driver has it. */
interface Watched {
  sent: { address: string; data: Uint8Array }[];
  given?: IsGiven;
  socket?: DatagramSocket;
  plain?: MatterDialer;
}
async function threadHouse(
  t: TestContext,
  o: { routes: () => readonly Route[]; at: string },
): Promise<{ r: Running; seen: Watched }> {
  const seen: Watched = { sent: [] };
  const r = await runningHouse(t, {
    // The one beside it lies here as well: only the question whether a device gave it can hold a datagram back.
    plays: {
      home: () => home(o.routes()),
      behind: new Map([
        [o.at, '::1'],
        [BESIDE, '::1'],
      ]),
    },
    dialer: (d) => {
      seen.plain = d;
      return {
        ...d,
        async udp(to, how) {
          const s = await d.udp(to, how);
          if (to !== 'home' || how?.family !== 6) return s;
          seen.socket = s;
          if (how.given !== undefined) seen.given = how.given;
          return {
            ...{ port: s.port, family: s.family, close: () => s.close() },
            onDatagram: (fn) => s.onDatagram(fn),
            async send(data, where) {
              await s.send(data, where);
              if (where !== undefined) seen.sent.push({ address: where.address, data });
            },
          };
        },
      };
    },
  });
  return { r, seen };
}
/** The number of the conversation in the head of a datagram of Matter. Nought is the opening, before there is a key. */
const conversation = ({ data }: { data: Uint8Array }): number =>
  Buffer.from(data.buffer, data.byteOffset, data.byteLength).readUInt16LE(1);

test('house.thread: a device behind a border router is added and acts, for the Matter driver alone and while the router says so', async (t) => {
  let routes: readonly Route[] = [ROUTE];
  const { r, seen } = await threadHouse(t, { routes: () => routes, at: THREAD });
  const lamp = await r.house.lamp('Lamp', { at: THREAD });
  const { devices } = await r.ask('pair', { proof: { code: lamp.code } });
  const part = devices[0]?.parts[0]?.id ?? '';
  const turned = async (value: 'on' | 'off'): Promise<string> =>
    (await r.ask('act', { part, ability: 'power', value, deadlineMs: 5_000 })).result;
  assert.equal(lamp.controllers, 1);
  assert.equal(await turned('on'), 'confirmed');
  assert.equal(lamp.is('onOff')['onOff'], true);
  // It is ours now, so its address counts without an adding, and no other of that network does.
  const port = lamp.node.state.network.operationalPort;
  assert.equal(seen.given?.(THREAD, port), true);
  assert.equal(seen.given?.(BESIDE, port), false);

  // The dialer asks that itself: an address of the same network that nobody gave is refused at the open socket.
  await assert.rejects(
    async () => seen.socket?.send(new Uint8Array([1]), { address: BESIDE, port }),
    refused,
  );

  // Another driver has the same dialer and no word of a device: by datagram or by stream it gets no farther than the home.
  const other = await seen.plain?.udp('home', { family: 6 });
  t.after(() => other?.close());
  const [to, one] = [{ address: THREAD, port }, new Uint8Array([1])];
  await assert.rejects(async () => other?.send(one, to), refused);
  await assert.rejects(
    async () => seen.plain?.connect(THREAD, port, { signal: AbortSignal.timeout(1_000) }),
    refused,
  );

  // The word of the router is over, or it is another router: the open socket of the Matter driver sends no more.
  for (const now of [[], [{ ...ROUTE, until: 0 }], [{ ...ROUTE, router: 'fe80::1%en1' }]]) {
    routes = now;
    await assert.rejects(async () => seen.socket?.send(one, to), refused);
  }
  routes = [ROUTE];
  assert.equal(await turned('off'), 'confirmed');
});

test('house.thread: a device that gives a global address is not written to, and the reason has its own words', async (t) => {
  const at = '2001:db8:0:1::5';
  const { r, seen } = await threadHouse(t, {
    routes: () => [{ ...ROUTE, prefix: '2001:db8:0:1::/64' }],
    at,
  });
  const lamp = await r.house.lamp('Lamp', { at });
  await assert.rejects(r.ask('pair', { proof: { code: lamp.code } }), fault('outside'));
  assert.deepEqual([lamp.manners.received, seen.sent.length, lamp.controllers], [0, 0, 0]);
});

test('house.thread: what has the number of the code and not its secret gets the opening alone, and nothing stays', async (t) => {
  const { r, seen } = await threadHouse(t, { routes: () => [ROUTE], at: THREAD });
  const [liar, other] = [await r.house.lamp('Liar', { at: THREAD }), await r.house.lamp('Other')];
  await assert.rejects(r.ask('pair', { proof: { code: liar.codeWith(other) } }), fault('wrong_code'));

  const sent = seen.sent.filter((s) => s.address === THREAD);
  assert.ok(sent.length > 0, 'it was asked');
  assert.deepEqual([...new Set(sent.map(conversation))], [0]);
  assert.deepEqual([liar.controllers, other.controllers], [0, 0]);
  // The adding is over, and with it the address.
  assert.equal(seen.given?.(THREAD, liar.node.state.network.operationalPort), false);
  // No thing, and no key of ours either: the house has no device.
  assert.deepEqual((await r.ask('describe', {})).paired, []);
  // What is left is written when the program ends, so it is looked at behind that.
  await r.restart();
  assert.equal(r.secrets.held.get(FABRIC_SECRET)?.byteLength ?? 0, 0);
});
