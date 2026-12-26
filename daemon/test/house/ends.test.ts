import assert from 'node:assert/strict';
import { Socket, createSocket } from 'node:dgram';
import { type Duplex, duplexPair } from 'node:stream';
import { type TestContext, test } from 'node:test';
import { AddressInUseError } from '@matter/general';
import { openHub } from '../../../fakes/house/index.ts';
import { DeviceNetwork } from '../../../fakes/house/net.ts';
import { systemClock } from '../../src/clock.ts';
import { HouseClient } from '../../src/house/links.ts';
import { loopbackDialer } from '../../src/house/local/dialer.ts';
import { HouseProgram } from '../../src/house/local/program.ts';
import { secretsOver, serveSecrets } from '../../src/house/local/secrets.ts';
import { dialedSigns } from '../../src/house/local/signs.ts';
import type { DatagramSocket, LocalDialer } from '../../src/house/ports.ts';
import { until } from '../support/scripted-client.ts';
import { lines, runningHouse, secrets } from './support/program.ts';

/** How many datagram sockets this process holds. While there is one it does not end. */
const open = (): number => process.getActiveResourcesInfo().filter((r) => r === 'UDPWrap').length;
/** Each send of a datagram fails from now on, as on a computer whose network has just gone. */
const noNetwork = (t: { mock: import('node:test').MockTracker }): (() => void) => {
  const { mock } = t.mock.method(Socket.prototype, 'send', (...a: unknown[]) => {
    const told = a.at(-1) as (e: Error) => void;
    process.nextTick(told, Object.assign(new Error('send ENETDOWN'), { code: 'ENETDOWN' }));
  });
  return () => mock.restore();
};

test('house.ends: a datagram that is on its way when its socket is closed is settled, and closing twice is once', async (t) => {
  const hub = await openHub();
  t.after(() => hub.close());
  const dialer = loopbackDialer({ log: lines(), hub: hub.port });
  const before = open();
  for (const to of ['home', 'mdns'] as const) {
    const s = await dialer.udp(to);
    const sent = s.send(new Uint8Array([1]), { address: '127.0.0.1', port: hub.port }).then(() => 'settled');
    await Promise.all([s.close(), s.close()]);
    assert.equal(await Promise.race([sent, new Promise((r) => setTimeout(r, 1_000, 'never'))]), 'settled');
    await until(() => open() <= before, `the end of the socket for ${to}`);
  }
});

test('house.ends: a group that cannot be left or joined leaves no socket behind', async (t) => {
  const hub = await openHub();
  t.after(() => hub.close());
  const log = lines();
  const dialer = loopbackDialer({ log, hub: hub.port });
  const before = open();
  const group = await dialer.udp('mdns');
  const back = noNetwork(t);
  await group.close();
  await until(() => open() <= before, 'the end of a socket that could not say goodbye');
  await assert.rejects(dialer.udp('ssdp'), /ENETDOWN/);
  await until(() => open() <= before, 'the end of a socket that joined nothing');
  back();
});

test('house.ends: of two groups the one that was joined is closed when the other cannot be', async () => {
  let closed = 0;
  const joined: DatagramSocket = {
    ...{ port: 1, family: 4, send: () => Promise.resolve(), onDatagram: () => () => undefined },
    close: () => Promise.resolve(void closed++),
  };
  const dialer: LocalDialer = {
    ...{
      own: () => [],
      interface: () => null,
      connect: () => Promise.reject(new Error('nothing is dialled here')),
    },
    udp: (to) => (to === 'mdns' ? Promise.resolve(joined) : Promise.reject(new Error('no'))),
  };
  const log = lines();
  dialedSigns({ dialer, clock: systemClock, log }).open([], () => undefined);
  await until(() => log.said.some((l) => l.includes('house.listen_failed')), 'the failure is said');
  assert.equal(closed, 1);
});

test('house.ends: a controller that does not close holds up neither the last removal nor the next adding', async (t) => {
  let isStuck = false;
  const stuck = Promise.withResolvers<void>();
  t.after(() => stuck.resolve());
  const r = await runningHouse(t, {
    dialer: (d) => ({
      ...d,
      async udp(to, o) {
        const s = await d.udp(to, o);
        const close = (): Promise<void> => s.close().then(() => (isStuck ? stuck.promise : undefined));
        return Object.assign(Object.create(s) as DatagramSocket, {
          ...{ close, port: s.port, family: s.family },
          send: s.send.bind(s),
          onDatagram: s.onDatagram.bind(s),
        });
      },
    }),
  });
  const [lamp, next] = [await r.house.lamp('Lamp'), await r.house.lamp('Next lamp')];
  const { devices } = await r.ask('pair', { proof: { code: lamp.code } });
  isStuck = true;
  assert.deepEqual(await r.ask('unpair', { ref: devices[0]?.id ?? '' }), { answered: true });
  isStuck = false;
  assert.equal((await r.ask('pair', { proof: { code: next.code } })).devices.length, 1);
});

/** Takes a number for the older kind of address, as another program does that was there first. Null when it is taken. */
const takes = (t: TestContext, port: number): Promise<number | null> =>
  new Promise((resolve) => {
    const s = createSocket('udp4');
    s.once('error', () => (s.close(), resolve(null)));
    s.bind({ port, address: '127.0.0.1', exclusive: true }, () => {
      t.after(() => void s.close());
      resolve(s.address().port);
    });
  });

test('house.ends: a number that another program has is no failure: the next one is taken', async (t) => {
  // matter.js takes a free number for the one kind of address and wants the same for the other. On a busy computer it is
  // gone now and then. Two are taken here for sure, and by chance some program has the next one as well.
  const asked: { port: number; isFree: boolean }[] = [];
  const taken: number[] = [];
  const r = await runningHouse(t, {
    dialer: (d) => ({
      ...d,
      async udp(to, o) {
        const told = (isFree: boolean): void => {
          if (to === 'home' && o?.family === 4) asked.push({ port: o.port ?? 0, isFree });
        };
        for (;;) {
          const s = await d.udp(to, o).catch((e: unknown) => {
            told(false);
            throw e;
          });
          told(true);
          if (to !== 'home' || o?.family !== 6 || taken.length === 2) return s;
          const port = await takes(t, s.port);
          if (port !== null) {
            taken.push(port);
            return s;
          }
          // Another program has it, and may let it go before matter.js asks.
          await s.close();
        }
      },
    }),
  });
  const lamp = await r.house.lamp('Lamp');
  assert.equal((await r.ask('pair', { proof: { code: lamp.code } })).devices.length, 1);
  assert.equal(taken.length, 2);
  assert.deepEqual(
    asked.slice(0, 2),
    taken.map((port) => ({ port, isFree: false })),
  );
  // It goes on while a number is taken, and stays with the first one that is free.
  assert.equal(
    asked.findIndex((a) => a.isFree),
    asked.length - 1,
    JSON.stringify(asked),
  );
});

test('house.ends: a device of the simulated house says of a taken number what matter.js can act on', async (t) => {
  const hub = await openHub();
  t.after(() => hub.close());
  const port = (await takes(t, 0)) ?? 0;
  const network = new DeviceNetwork(hub, '02:00:00:00:00:01', {
    isOff: false,
    delayMs: 0,
    received: 0,
    sent: 0,
  });
  const before = open();
  await assert.rejects(network.createUdpSocket({ type: 'udp4', listeningPort: port }), AddressInUseError);
  await until(() => open() <= before, 'the end of a socket that got no number');
});

test('house.ends: a channel that breaks off under one program does not end the other', async () => {
  // Killed with something unread, a program leaves its channel with ECONNRESET and not with an end.
  const base = { clock: systemClock, log: lines() };
  const silent = { open: () => () => undefined, ask: () => undefined };
  const breaks: [string, (stream: Duplex) => unknown][] = [
    ['the daemon', (stream) => client(stream)],
    ['the keeper of the secrets', (stream) => serveSecrets(stream, secrets())],
    ['who asks for a secret', (stream) => secretsOver(stream)],
    [
      'the house',
      (stream) =>
        new HouseProgram({
          ...{ ...base, stream, signs: silent, drivers: [] },
          dialer: loopbackDialer({ log: base.log, hub: 1 }),
        }).start(),
    ],
  ];
  const client = (stream: Duplex): HouseClient =>
    new HouseClient({
      ...{ ...base, channel: { stream, onEnd: (fn) => void stream.once('close', fn) } },
      ...{ onEvent: () => undefined, onEnd: () => undefined },
    });
  const thrown: string[] = [];
  const hear = (e: Error): void => void thrown.push(e.message);
  process.on('uncaughtException', hear);
  try {
    for (const [who, listens] of breaks) {
      const [mine] = duplexPair();
      await listens(mine);
      const closed = new Promise((resolve) => mine.once('close', resolve));
      mine.destroy(new Error(who));
      await closed;
    }
    await new Promise((resolve) => setImmediate(resolve));
  } finally {
    process.off('uncaughtException', hear);
  }
  assert.deepEqual(thrown, []);
});
