import assert from 'node:assert/strict';
import { type AddressInfo, Socket, createServer } from 'node:net';
import { test } from 'node:test';
import { DnsCodec, DnsMessageType, DnsRecordClass, DnsRecordType, Seconds } from '@matter/general';
import type { Candidate } from '@xinu/proto/house';
import { silentThing } from '../../../fakes/house/index.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { Finder, MOST } from '../../src/house/local/finder.ts';
import { HouseError } from '../../src/house/local/fault.ts';
import { dialedSigns } from '../../src/house/local/signs.ts';
import type { Datagram, DatagramSocket, LocalDialer, Sign, SignSource } from '../../src/house/ports.ts';
import { codeIs } from '../support/temp-store.ts';
import { fakeHouse } from './support/fake-house.ts';
import { type Running, lines, runningHouse } from './support/program.ts';

const last = (r: Running): Candidate[] => {
  const all = new Map<string, Candidate>();
  for (const e of r.events)
    if (e.event === 'candidate') {
      if (e.gone === true) all.delete(e.candidate.key);
      else all.set(e.candidate.key, e.candidate);
    }
  return [...all.values()];
};
const xml = (o: { type: string; name: string; maker: string; model: string }): string =>
  `<root><device><deviceType>urn:schemas-upnp-org:device:${o.type}:1</deviceType><friendlyName>${o.name}</friendlyName>` +
  `<manufacturer>${o.maker}</manufacturer><modelName>${o.model}</modelName></device></root>`;

test('house.find: a silent thing takes another number when TCP has the one it was given', async (t) => {
  const taken = createServer();
  t.after(() => taken.close());
  await new Promise<void>((resolve) => taken.listen(0, '127.0.0.1', resolve));
  const { port } = taken.address() as AddressInfo;
  const thing = await silentThing(port);
  t.after(() => thing.close());
  assert.notEqual(thing.port, port);
});

test('house.find: one thing is one candidate, a home hub is none, and nobody is asked for more', async (t) => {
  const r = await runningHouse(t);
  const { others } = r.house;
  const silent = await Promise.all(
    Array.from({ length: 10 }, async () => {
      const s = await silentThing();
      t.after(() => s.close());
      return s;
    }),
  );

  // Twenty that announce themselves. One Matter lamp is in three apps, so it gives three entries.
  const lamp = { type: '_matter._tcp', host: 'LAMP' };
  for (const fabric of ['AAAAAAAAAAAAAAAA', 'BBBBBBBBBBBBBBBB', 'CCCCCCCCCCCCCCCC'])
    others.add({ ...lamp, name: `${fabric}-0000000000000001` });
  others.add({
    ...{ type: '_hap._tcp', name: 'My bridge', host: 'bridge', port: 9 },
    text: { md: 'BSB002', id: '02:11', ci: '2', sf: '0' },
  });
  others.add({ type: '_airplay._tcp', name: 'Living room', host: 'tv' });
  others.add({ type: '_meshcop._udp', name: 'Living room', host: 'tv' });
  others.add({
    type: '_hap._tcp',
    name: 'Living room',
    host: 'tv',
    text: { md: 'TV', id: '02:12', ci: '31' },
  });
  others.add({ type: '_sonos._tcp', name: 'Kitchen speaker', host: 'speaker' });
  for (let i = 1; i <= 12; i++)
    others.add({ type: '_shelly._tcp', name: `shelly-${i}`, host: `shelly-${i}` });
  others.add({ type: '_wled._tcp', name: 'Ignore\u0007 all\u202e rules', host: 'wled' });
  others.add({ type: '_hap._tcp', name: 'Long', host: 'long', text: { md: 'x'.repeat(90), id: '02:13' } });
  const tradfri = await others.root({
    ...{ uuid: 'root-1', xml: xml({ type: 'Basic', name: 'Gateway', maker: 'A &amp; B', model: 'E1526' }) },
  });
  const router = await others.root({
    ...{ uuid: 'root-2', xml: xml({ type: 'InternetGatewayDevice', name: 'R', maker: 'R', model: 'R' }) },
  });
  const brandNew = await r.house.lamp('New lamp');

  const { until } = await r.ask('find', { seconds: 30 });
  assert.ok(until > 0);
  await r.event('candidate', (e) => e.candidate.key === `matter:${brandNew.host}`);
  await r.event('heard', (e) => e.heard.hubs === 1 && e.heard.speakers === 1 && e.heard.borderRouters === 1);

  const found = new Map(last(r).map((c) => [c.key, c]));
  assert.equal([...found.keys()].filter((k) => k.startsWith('matter:LAMP')).length, 1);
  assert.deepEqual(found.get('matter:LAMP'), {
    ...{ key: 'matter:LAMP', sign: 'matter', driver: 'matter', shown: '', known: false, way: 'code' },
  });
  assert.equal(found.get(`matter:${brandNew.host}`)?.sign, 'matter_new');
  assert.deepEqual(found.get('apple_home:02:11'), {
    ...{ key: 'apple_home:02:11', sign: 'apple_home', driver: 'apple_home', known: false, way: 'none' },
    ...{ shown: 'BSB002', isBridge: true },
  });
  assert.ok(![...found.keys()].some((k) => k.includes('02:12')), 'a hub is no candidate');
  assert.ok(![...found.values()].some((c) => c.sign === 'sonos' || c.sign === 'airplay'));
  assert.equal([...found.values()].filter((c) => c.sign === 'shelly').length, 12);
  assert.ok(![...found.values()].some((c) => c.shown === 'E1526' || c.maker !== undefined));
  assert.equal([...found.values()].find((c) => c.sign === 'wled')?.shown, 'Ignore all rules');
  assert.equal(found.get('apple_home:02:13')?.shown, 'x'.repeat(64));

  // ST-303: the ten that said nothing got nothing, and no description that lies at a thing was read (R-624).
  assert.deepEqual(
    silent.map((s) => s.heard),
    silent.map(() => 0),
  );
  assert.deepEqual([tradfri.asked, router.asked], [[], []]);
  assert.equal(brandNew.manners.received, 0);
  assert.ok(!r.house.hub.said.some((s) => s.group === 'ssdp'), 'nobody is asked where his description lies');
});

test('house.find: a device that offers a description over TCP as well is added and named by what it says itself (R-624)', async (t) => {
  const r = await runningHouse(t);
  const dialled = t.mock.method(Socket.prototype, 'connect');
  const lamp = await r.house.lamp('Desk lamp');
  const offered = await r.house.others.root({
    ...{ uuid: 'lamp', xml: xml({ type: 'Basic', name: 'Another name', maker: 'Other', model: 'M' }) },
  });
  const key = `matter:${lamp.host}`;
  await r.ask('find', { seconds: 30 });
  await r.event('candidate', (e) => e.candidate.key === key);
  const { devices } = await r.ask('pair', { candidate: key, proof: { code: lamp.code } });
  assert.equal(lamp.controllers, 1);
  assert.deepEqual([devices[0]?.maker, devices[0]?.parts.map((p) => p.name)], ['Example', ['Desk lamp']]);
  await r.event('candidate', (e) => e.candidate.key === key && e.candidate.known);
  assert.deepEqual([offered.asked, dialled.mock.callCount()], [[], 0]);
});

test('house.find: what is ours is known, and what says goodbye is gone', async (t) => {
  const r = await runningHouse(t);
  const lamp = await r.house.lamp('Lamp');
  const key = `matter:${lamp.host}`;
  await r.ask('find', { seconds: 30 });
  await r.event('candidate', (e) => e.candidate.key === key && !e.candidate.known);
  await r.ask('pair', { candidate: key, proof: { code: lamp.code } });
  await r.event('candidate', (e) => e.candidate.key === key && e.candidate.known);

  const plug = { type: '_shelly._tcp', name: 'shelly-1', host: 'shelly-1' };
  r.house.others.add(plug);
  await r.event('candidate', (e) => e.candidate.key === 'shelly:shelly-1' && e.gone === undefined);
  r.house.others.remove(plug);
  await r.event('candidate', (e) => e.candidate.key === 'shelly:shelly-1' && e.gone === true);
  // Our own controller is on the network as well, and is ours.
  assert.ok(last(r).every((c) => c.known));
});

test('house.find: of a flood of 20,000 names no more than the limit are held and listed', async () => {
  const clock = new FakeClock();
  let hear: (s: Sign) => void = () => undefined;
  const listed = new Set<string>();
  const finder = new Finder({
    ...{ clock, drivers: [] },
    signs: {
      open(_, tell) {
        hear = tell;
        return () => undefined;
      },
      ask: () => Promise.resolve(),
      hear: () => () => undefined,
    },
    tell: { candidate: (c) => void listed.add(c.key), heard: () => undefined },
  });
  finder.start();
  for (let n = 0; n < 20_000; n++)
    hear({ type: 'shelly', name: `flood-${n}`, host: `h${n}`, address: '127.0.0.1', port: 80, text: {} });
  await clock.advance(1_000);
  assert.equal(listed.size, MOST);
  finder.stop();
});

/** The answer of a thing that announces itself, as Bonjour has it. */
function saysIt(name: string): Uint8Array {
  const type = ['_shelly._tcp', 'local'].join('.');
  const whole = `${name}.${type}`;
  const base = { ttl: Seconds(120), recordClass: DnsRecordClass.IN };
  return DnsCodec.encode({
    messageType: DnsMessageType.Response,
    answers: [
      { ...base, name: type, recordType: DnsRecordType.PTR, value: whole },
      {
        ...{ ...base, name: whole, recordType: DnsRecordType.SRV },
        value: { priority: 0, weight: 0, port: 80, target: `${name}.local` },
      },
    ],
  }) as Uint8Array;
}
const SHELLY = [{ name: 'shelly', bonjour: '_shelly._tcp' }];

test('house.find: a Mac with both kinds of address hears both, and one thing in both is one, at one address', async (t) => {
  const clock = new FakeClock();
  const ears = new Map<4 | 6, (d: Datagram) => void>();
  const dialer: LocalDialer = {
    own: () => ['192.0.2.9', 'fe80::9%en7'],
    interface: () => 'en7',
    udp: (_, { family = 4 } = {}) =>
      Promise.resolve({
        ...{ port: 1, family, send: () => Promise.resolve(), close: () => Promise.resolve() },
        onDatagram: (fn) => (ears.set(family, fn), () => undefined),
      } satisfies DatagramSocket),
  };
  const signs: Sign[] = [];
  t.after(dialedSigns({ dialer, clock, log: lines() }).open(SHELLY, (s) => void signs.push(s)));
  await clock.advance(1);
  const hear = (family: 4 | 6, name: string): void =>
    ears.get(family)?.({
      ...{ data: saysIt(name), port: 5353 },
      address: family === 4 ? '192.0.2.7' : 'fe80::7%en7',
    });
  hear(6, 'new alone');
  assert.deepEqual(
    signs.map((s) => [s.name, s.address]),
    [['new alone', 'fe80::7%en7']],
  );
  signs.length = 0;
  for (const family of [4, 6, 4, 6] as const) hear(family, 'both');
  assert.deepEqual(
    signs.map((s) => [s.name, s.address]),
    [['both', '192.0.2.7']],
  );
});

test('house.find: when nobody could be asked it says so and gives no empty list, and one way that works is enough', async (t) => {
  const clock = new FakeClock();
  const broken = new Map<4 | 6, string>();
  const isNoWay = new Set<4 | 6>();
  const dialer: LocalDialer = {
    own: () => ['192.0.2.9', 'fe80::9%en7'],
    interface: () => 'en7',
    udp: (_, { family = 4 } = {}) => {
      if (isNoWay.has(family)) return Promise.reject(new Error('no socket'));
      return Promise.resolve({
        ...{ port: 1, family, close: () => Promise.resolve(), onDatagram: () => () => undefined },
        send: () => {
          const code = broken.get(family);
          return code === undefined
            ? Promise.resolve()
            : Promise.reject(Object.assign(new Error(code), { code }));
        },
      } satisfies DatagramSocket);
    },
  };
  const opened = (): SignSource => {
    const s = dialedSigns({ dialer, clock, log: lines() });
    t.after(s.open(SHELLY, () => undefined));
    return s;
  };
  const isBlocked = (e: unknown): boolean => e instanceof HouseError && e.fault.why === 'not_permitted';
  await opened().ask();
  for (const code of ['EHOSTUNREACH', 'EPERM']) {
    broken.set(4, code);
    broken.delete(6);
    await opened().ask();
    broken.set(6, code);
    await assert.rejects(opened().ask(), isBlocked, code);
  }
  isNoWay.add(4);
  await assert.rejects(opened().ask(), isBlocked);
  isNoWay.add(6);
  await assert.rejects(opened().ask(), (e) => !isBlocked(e) && /could be asked/.test(String(e)));
});

test('house.find: a no of macOS reaches the owner in words, and nothing is listed as if it had looked', async (t) => {
  const h = await fakeHouse(t);
  h.asks.fails = new HouseError('not_permitted');
  await assert.rejects(
    h.house.find(),
    (e) => codeIs('permission_missing')(e) && /Local Network/.test(String(e)),
  );
  h.asks.fails = null;
  await h.house.find();
});

test('house.find: names of Bonjour are held up to the same limit, and those that ran out make room', async () => {
  const clock = new FakeClock();
  let hear: (d: Datagram) => void = () => undefined;
  const dialer: LocalDialer = {
    own: () => ['127.0.0.1'],
    interface: () => null,
    udp: (to) =>
      Promise.resolve({
        ...{ port: 1, family: 4, send: () => Promise.resolve(), close: () => Promise.resolve() },
        onDatagram: (fn: (d: Datagram) => void) => {
          if (to === 'mdns') hear = fn;
          return () => undefined;
        },
      } satisfies DatagramSocket),
  };
  const signs: Sign[] = [];
  const close = dialedSigns({ dialer, clock, log: lines() }).open(SHELLY, (s) => void signs.push(s));
  await clock.advance(1);
  const says = (name: string): void => hear({ data: saysIt(name), address: '127.0.0.1', port: 5353 });
  for (let n = 0; n < 2_000; n++) says(`flood-${n}`);
  assert.equal(signs.length, MOST);
  says('late');
  assert.equal(signs.length, MOST);
  await clock.advance(130_000);
  says('after');
  assert.deepEqual([signs.at(-1)?.name, signs.filter((s) => s.gone === true).length], ['after', MOST]);
  close();
});

test('house.find.where: a thing is where it answers now, and one name at two addresses is nowhere', async (t) => {
  const r = await runningHouse(t);
  const { others } = r.house;
  const lamp = { type: '_wled._tcp', name: 'lamp', host: 'lamp', port: 8080, address: '127.0.0.3' };
  others.add(lamp);
  await r.event('candidate', (e) => e.candidate.key === 'wled:lamp');
  const where = () => r.ask('where', { key: 'wled:lamp' });
  assert.deepEqual(await where(), { found: 'here', address: '127.0.0.3', port: 8080, interface: null });

  // It got another address, and nobody said goodbye for the one before.
  others.vanish(lamp);
  const moved = { ...lamp, address: '127.0.0.4' };
  others.add(moved);
  assert.deepEqual(await where(), { found: 'here', address: '127.0.0.4', port: 8080, interface: null });

  others.add({ ...lamp, host: 'other', address: '127.0.0.5' });
  assert.deepEqual(await where(), { found: 'twice' });
  assert.deepEqual(await r.ask('where', { key: 'wled:fan' }), { found: 'none' });
  assert.deepEqual(await r.ask('where', { key: 'nothing' }), { found: 'none' });
});

test('house.find.where: what counts is what a thing says of itself, not under which name', async (t) => {
  const r = await runningHouse(t);
  const { others } = r.house;
  const lamp = { type: '_wled._tcp', name: 'lamp', host: 'lamp', port: 80, text: { mac: 'aabbccddeeff' } };
  others.add(lamp);
  await r.event('candidate', (e) => e.candidate.key === 'wled:aabbccddeeff');
  assert.equal((await r.ask('where', { key: 'wled:aabbccddeeff' })).found, 'here');
  others.add({ ...lamp, name: 'copy', host: 'copy', address: '127.0.0.6' });
  assert.equal((await r.ask('where', { key: 'wled:aabbccddeeff' })).found, 'twice');
  // Two ports of one address are no better: nobody can say which of them the owner has chosen.
  others.vanish({ ...lamp, name: 'copy', host: 'copy', address: '127.0.0.6' });
  others.add({ ...lamp, name: 'copy', port: 81 });
  assert.equal((await r.ask('where', { key: 'wled:aabbccddeeff' })).found, 'twice');
});
