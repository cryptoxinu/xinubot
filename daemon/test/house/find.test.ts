import assert from 'node:assert/strict';
import { type AddressInfo, createServer } from 'node:net';
import { test } from 'node:test';
import { DnsCodec, DnsMessageType, DnsRecordClass, DnsRecordType, Seconds } from '@matter/general';
import type { Candidate } from '@xinu/proto/house';
import { silentThing } from '../../../fakes/house/index.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { Finder, MOST } from '../../src/house/local/finder.ts';
import { dialedSigns } from '../../src/house/local/signs.ts';
import type { Datagram, DatagramSocket, LocalDialer, Sign } from '../../src/house/ports.ts';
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
  // One that points somewhere else is not followed.
  const [elsewhere] = silent;
  await others.root({ uuid: 'root-3', xml: null, at: `http://127.0.0.2:${elsewhere?.port}/x` });
  const brandNew = await r.house.lamp('New lamp');

  const { until } = await r.ask('find', { seconds: 30 });
  assert.ok(until > 0);
  await r.event('candidate', (e) => e.candidate.key === 'root_device:root-1');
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
  assert.deepEqual(found.get('root_device:root-1')?.maker, 'A & B');
  assert.ok(!found.has('root_device:root-2') && !found.has('root_device:root-3'));
  assert.equal([...found.values()].find((c) => c.sign === 'wled')?.shown, 'Ignore all rules');
  assert.equal(found.get('apple_home:02:13')?.shown, 'x'.repeat(64));

  // ST-303: the ten that said nothing got nothing, and of the others only a description was read, once.
  assert.deepEqual(
    silent.map((s) => s.heard),
    silent.map(() => 0),
  );
  assert.deepEqual(tradfri.asked, ['GET /description.xml']);
  assert.deepEqual(router.asked, ['GET /description.xml']);
  assert.equal(brandNew.manners.received, 0);
  const searches = r.house.hub.said.filter((s) => s.data.toString('latin1').startsWith('M-SEARCH'));
  assert.equal(searches.length, 1, 'one search of SSDP');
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

/** Who answers the search with one new name after the other. */
const answerOf = (n: number): Datagram => ({
  ...{ address: '127.0.0.1', port: 1900 },
  data: Buffer.from(
    [
      'HTTP/1.1 200 OK',
      `USN: uuid:flood-${n}::upnp:rootdevice`,
      'LOCATION: http://127.0.0.1:9/x',
      '',
      '',
    ].join('\r\n'),
  ),
});

test('house.find: a flood of 20,000 names is one limit for what is held, listed and read, and a few reads at a time', async () => {
  const clock = new FakeClock();
  let hear: Record<string, (d: Datagram) => void> = {};
  let [open, most, dials] = [0, 0, 0];
  const waiting: (() => void)[] = [];
  const dialer: LocalDialer = {
    own: () => [],
    interface: () => null,
    udp: (to) =>
      Promise.resolve({
        ...{ port: 1, family: 4, send: () => Promise.resolve(), close: () => Promise.resolve() },
        onDatagram: (fn: (d: Datagram) => void) => {
          hear = { ...hear, [to]: fn };
          return () => undefined;
        },
      } satisfies DatagramSocket),
    connect: () => {
      dials += 1;
      most = Math.max(most, (open += 1));
      return new Promise((_, reject) => {
        waiting.push(() => {
          open -= 1;
          reject(new Error('it says nothing'));
        });
      });
    },
  };
  const finder = new Finder({
    ...{ dialer, clock, drivers: [], signs: dialedSigns({ dialer, clock, log: lines() }) },
    tell: { candidate: () => undefined, heard: () => undefined },
  });
  finder.start();
  finder.search();
  await clock.advance(1);
  for (let n = 0; n < 20_000; n++) hear['ssdp']?.(answerOf(n));
  assert.equal(open, 8);
  while (waiting.length > 0) {
    waiting.shift()?.();
    await clock.advance(0);
  }
  assert.deepEqual([dials, most], [MOST, 8]);
  finder.stop();
});

test('house.find: names of Bonjour are held up to the same limit, and those that ran out make room', async () => {
  const clock = new FakeClock();
  let hear: (d: Datagram) => void = () => undefined;
  const dialer: LocalDialer = {
    own: () => [],
    interface: () => null,
    connect: () => Promise.reject(new Error('nothing is dialled here')),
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
  const close = dialedSigns({ dialer, clock, log: lines() }).open(
    [{ name: 'shelly', bonjour: '_shelly._tcp' }],
    (s) => void signs.push(s),
  );
  await clock.advance(1);
  const says = (name: string): void => {
    const type = ['_shelly._tcp', 'local'].join('.');
    const whole = `${name}.${type}`;
    const base = { ttl: Seconds(120), recordClass: DnsRecordClass.IN };
    const data = DnsCodec.encode({
      messageType: DnsMessageType.Response,
      answers: [
        { ...base, name: type, recordType: DnsRecordType.PTR, value: whole },
        {
          ...{ ...base, name: whole, recordType: DnsRecordType.SRV },
          value: { priority: 0, weight: 0, port: 80, target: `${name}.local` },
        },
      ],
    }) as Uint8Array;
    hear({ data, address: '127.0.0.1', port: 5353 });
  };
  for (let n = 0; n < 2_000; n++) says(`flood-${n}`);
  assert.equal(signs.length, MOST);
  says('late');
  assert.equal(signs.length, MOST);
  await clock.advance(130_000);
  says('after');
  assert.deepEqual([signs.at(-1)?.name, signs.filter((s) => s.gone === true).length], ['after', MOST]);
  close();
});
