import assert from 'node:assert/strict';
import { type AddressInfo, type Server, type Socket, createServer } from 'node:net';
import { duplexPair } from 'node:stream';
import { type TestContext, test } from 'node:test';
import { FakeHue } from '../../../fakes/house/index.ts';
import type { Logger } from '../../src/log.ts';
import { sayWaysOut, WaysOut } from '../../src/house/local/ways-out.ts';
import { type Faces, isFrom, whyNot } from '../../src/house/near/judge.ts';
import { nearProgram } from '../../src/house/near/program.ts';
import { simulatedOpen } from '../../src/house/near/send.ts';
import {
  type Answer,
  LONGEST_TYPE,
  MOST_MS,
  type Send,
  fromNear,
  toNear,
} from '../../src/house/near/wire.ts';
import { linesOf } from '../../src/house/lines.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { until } from '../support/scripted-client.ts';

const face = (cidr: string, internal = false): { address: string; cidr: string; internal: boolean } => ({
  ...{ address: cidr.split('/')[0] ?? '', cidr, internal },
});
const FACES: Faces = {
  lo0: [face('127.0.0.1/8', true), face('::1/128', true)],
  en0: [face('192.0.2.10/24'), face('2001:db8:1::10/64'), face('fe80::10/64')],
  en1: [face('198.51.100.10/24'), face('fe80::11/64')],
};
const ways = (all: string[] | null): WaysOut => {
  const w = new WaysOut();
  w.hear({ waysOut: all });
  return w;
};

test('house.near.judge: only another device on the network where it was heard, in whatever spelling an address comes', () => {
  const routers = ways(['192.0.2.1', '2001:db8:1::1', 'fe80::1%en0']);
  const why = (address: string, on = 'en0', faces = FACES): unknown =>
    whyNot(address, { ways: routers, faces, on });
  for (const good of ['192.0.2.20', '::ffff:192.0.2.20', '2001:db8:1::20', 'fe80::20%en0'])
    assert.equal(why(good), null, good);
  for (const router of ['192.0.2.1', '::ffff:192.0.2.1', '2001:DB8:1:0::1', 'fe80::1%en0'])
    assert.equal(why(router), 'router', router);
  // Of every interface, also one that is not the home's, and the one that is this Mac alone.
  for (const mine of [
    ...['192.0.2.10', '::ffff:192.0.2.10', '198.51.100.10', '2001:db8:1:0::10'],
    ...['fe80::10%en0', 'fe80::11%en0', '127.0.0.1', '::1', '::ffff:127.0.0.1'],
  ])
    assert.equal(why(mine), 'this_mac', mine);
  for (const other of [
    ...[
      '198.51.100.20',
      '203.0.113.5',
      '0.0.0.0',
      '127.0.0.2',
      '::',
      '2001:db8:2::20',
      'fe80::20',
      'fe80::20%en1',
    ],
    ...['224.0.0.251', 'ff02::fb%en0', 'lamp', '', '192.0.2.20:80', '0300.0.2.20', '3221226004'],
  ])
    assert.equal(why(other), 'not_home', other);
  assert.equal(why('127.0.0.2', 'lo0'), 'not_home', 'the interface that is this Mac alone is no home');
  for (const none of ['en7', 'constructor', '']) assert.equal(why('192.0.2.20', none), 'not_home', none);
  assert.equal(why('192.0.2.20', 'en0', {}), 'not_home', 'a list that the system did not give');
});

test('house.near.judge: while nobody has said the routers, every address is refused', () => {
  const o = { faces: FACES, on: 'en0' };
  assert.equal(whyNot('192.0.2.20', { ...o, ways: new WaysOut() }), 'ways_unknown');
  assert.equal(whyNot('192.0.2.20', { ...o, ways: ways(null) }), 'ways_unknown');
  assert.equal(whyNot('192.0.2.20', { ...o, ways: ways([]) }), null, 'a network without a router');
});

test('house.near.judge: a connection counts only when its own end is an address of the interface where the device was heard', () => {
  for (const mine of ['192.0.2.10', '::ffff:192.0.2.10', '2001:db8:1::10'])
    assert.equal(isFrom(mine, FACES, 'en0'), true, mine);
  // The same numbers lead somewhere else over a VPN, whose own end has an address of another interface.
  for (const other of ['198.51.100.10', '192.0.2.20', '127.0.0.1', ''])
    assert.equal(isFrom(other, FACES, 'en0'), false, other);
  for (const none of ['en7', 'constructor', '']) assert.equal(isFrom('192.0.2.10', FACES, none), false, none);
});

test('house.near.wire: a line of another form is refused, and what stood in it is not told', () => {
  const good = { id: 1, op: 'send', address: '192.0.2.20', interface: 'en0', method: 'GET', path: '/a' };
  const q = { ...good, headers: [['x-key', 'hush']], body: null, by: 1_000 };
  assert.deepEqual(toNear(JSON.stringify(q)), q);
  for (const bad of [
    ...[{ path: 'http://192.0.2.1/' }, { path: '/a b' }, { path: '/a\r\nx: y' }, { method: 'DELETE' }],
    ...[{ headers: [['Host', 'hush']] }, { headers: [['Content-Length', '0']] }, { body: 'aHVzaA==' }],
    ...[{ headers: [['x-key', 'hush\r\nHost: router']] }, { headers: [['x key', 'hush']] }, { op: 'dial' }],
    ...[{ ms: 0 }, { ms: MOST_MS + 1 }, { ms: '3000' }, { by: undefined }, { by: 0 }, { by: '1000' }],
  ])
    assert.throws(
      () => toNear(JSON.stringify({ ...q, ...bad })),
      (e: Error) => e instanceof TypeError && !e.message.includes('hush') && !e.message.includes('router'),
      JSON.stringify(bad),
    );
  for (const line of ['{"key":hush}', 'hush', '["hush"]'])
    assert.throws(
      () => toNear(line),
      (e: Error) => !e.message.includes('hush'),
    );
  assert.deepEqual(toNear(JSON.stringify({ ...q, ms: 3_000 })), { ...q, ms: 3_000 });
  const [name, print] = ['ecb5fafffe0a1b2c', 'a'.repeat(64)];
  for (const cert of [
    { name, pin: null },
    { name, pin: print },
  ])
    assert.deepEqual(toNear(JSON.stringify({ ...q, cert })), { ...q, cert });
  for (const cert of [
    null,
    true,
    {},
    { name },
    { name, pin: 'aa' },
    { name: 'a b', pin: null },
    { pin: print },
  ])
    assert.throws(() => toNear(JSON.stringify({ ...q, cert })), /cert/);
  assert.throws(() => fromNear('{"id":1,"failed":"no idea"}'), TypeError);
  // The program has read what a stranger said, so no more is taken from it than it may say.
  const answer = { id: 1, status: 200, type: 'text/plain', body: '' };
  assert.deepEqual(fromNear(JSON.stringify(answer)), answer);
  assert.deepEqual(fromNear(JSON.stringify({ ...answer, seal: print })), { ...answer, seal: print });
  assert.throws(() => fromNear(JSON.stringify({ ...answer, seal: 'what it likes' })), TypeError);
  for (const bad of [
    ...[{ status: 99 }, { status: 600 }, { status: 200.5 }, { status: '200' }],
    ...[{ type: 'x'.repeat(LONGEST_TYPE + 1) }, { body: 'x'.repeat(350_000) }],
  ])
    assert.throws(() => fromNear(JSON.stringify({ ...answer, ...bad })), TypeError, Object.keys(bad)[0]);
});

/** A home in which this machine stands at an address of its own, so that the others of it are devices. */
const HOME: Faces = { lo: [{ address: '127.0.0.9', cidr: '127.0.0.9/8', internal: false }] };

class Device {
  dials = 0;
  /** All that reached it. */
  said = '';
  /** With what it answers once a request is there. Null: with nothing. */
  answer: string | null =
    'HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 11\r\n\r\n{"on":true}';
  readonly #server: Server;
  constructor(server: Server) {
    this.#server = server;
    server.on('connection', (c: Socket) => {
      this.dials += 1;
      c.on('error', () => undefined);
      c.on('data', (d: Buffer) => {
        this.said += d.toString('latin1');
        if (this.answer !== null) c.write(this.answer);
      });
    });
  }
  get port(): number {
    return (this.#server.address() as AddressInfo).port;
  }
}
async function device(t: TestContext): Promise<Device> {
  const server = createServer();
  const open = new Set<Socket>();
  server.on('connection', (c) => open.add(c));
  t.after(() => {
    for (const c of open) c.destroy();
    server.close();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return new Device(server);
}

interface Started {
  ask: (more?: Partial<Send>) => Promise<Answer>;
  routers: (all: string[] | null) => void;
  clock: FakeClock;
  logged: string[];
  write: (line: string) => void;
}
/** On one machine every connection leaves from the same address, whatever stands in the played interfaces. */
const fromHere = (address: string, on: string): boolean => address === '127.0.0.1' && on === 'lo';
async function started(
  t: TestContext,
  d: Pick<Device, 'port'>,
  faces: () => Faces = () => HOME,
  isFromIt = fromHere,
): Promise<Started> {
  const [mine, its] = duplexPair();
  const [host, itsHost] = duplexPair();
  t.after(() => {
    for (const s of [mine, its, host, itsHost]) s.destroy();
  });
  const clock = new FakeClock();
  const logged: string[] = [];
  const log: Logger = {
    info: (event) => void logged.push(event),
    error: (event, e) => void logged.push(`${event} ${String(e)}`),
  };
  const answers = new Map<number, (a: Answer) => void>();
  let isReady = false;
  linesOf(mine, (line) => {
    const m = fromNear(line);
    if ('event' in m) isReady = true;
    else answers.get(m.id)?.(m);
  });
  nearProgram({
    open: simulatedOpen,
    stream: its,
    host: itsHost,
    port: d.port,
    faces,
    isFrom: isFromIt,
    clock,
    log,
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(isReady, false, 'before the first word of Xinu Host it would refuse every device');
  sayWaysOut(host, null);
  await until(() => isReady, 'ready');
  /** Two ways lead to the program, so what the host has said is there first only once it was read. */
  let heard: Promise<unknown> = Promise.resolve();
  let next = 1;
  const write = (line: string): void => void mine.write(`${line}\n`);
  return {
    ...{ clock, logged, write },
    routers(all) {
      sayWaysOut(host, all);
      heard = new Promise((resolve) => setImmediate(resolve));
    },
    ask(more = {}) {
      const id = next++;
      const q: Send = {
        ...{ id, op: 'send', address: '127.0.0.1', interface: 'lo', method: 'GET', path: '/state' },
        ...{ headers: [['x-key', 'hush']], body: null, by: clock.now() + 60_000 },
        ...more,
      };
      const answer = new Promise<Answer>((resolve) => answers.set(id, resolve));
      return heard.then(() => (write(JSON.stringify(q)), answer));
    },
  };
}
const failed = (a: Answer): string => ('failed' in a ? a.failed : `answered ${a.status}`);

test('house.near.sends: one request to the one port, with the key on it, and the answer comes back as it is', async (t) => {
  const d = await device(t);
  const p = await started(t, d);
  p.routers(['127.0.0.2']);
  const a = await p.ask({
    method: 'PUT',
    path: '/state?x=1',
    body: Buffer.from('{"on":true}').toString('base64'),
  });
  assert.ok('status' in a);
  assert.deepEqual([a.status, a.type], [200, 'application/json']);
  assert.equal(Buffer.from(a.body, 'base64').toString(), '{"on":true}');
  assert.match(d.said, /^PUT \/state\?x=1 HTTP\/1\.1\r\n/);
  assert.match(d.said, /\r\nx-key: hush\r\n/i);
  assert.ok(d.said.toLowerCase().includes(`\r\nhost: 127.0.0.1:${d.port}\r\n`), d.said);
  assert.ok(d.said.endsWith('{"on":true}'));
  // Each request has a connection of its own, and so is judged by itself.
  await p.ask();
  assert.equal(d.dials, 2);
});

test('house.near.refuses: a router, this Mac at its address of the home and unknown routers are not even dialled', async (t) => {
  const d = await device(t);
  let faces = HOME;
  const p = await started(t, d, () => faces);
  assert.equal(failed(await p.ask()), 'ways_unknown', 'the routers are not known');
  p.routers(['127.0.0.1']);
  assert.equal(failed(await p.ask()), 'router');
  p.routers(['127.0.0.2']);
  assert.equal(failed(await p.ask({ address: '::ffff:127.0.0.2' })), 'router');
  assert.equal(failed(await p.ask({ address: '192.0.2.20' })), 'not_home');
  faces = { ...HOME, other: [{ address: '127.0.0.1', cidr: '127.0.0.1/32', internal: false }] };
  assert.equal(failed(await p.ask()), 'this_mac', 'an address that this Mac has got meanwhile');
  faces = HOME;
  p.write('no line of ours');
  p.routers(['router']);
  assert.equal(failed(await p.ask()), 'ways_unknown', 'a router that cannot be read');
  assert.equal(d.dials, 0);
});

test('house.near.refuses: the open connection is judged again, and the key stays here when its address has become ours', async (t) => {
  const d = await device(t);
  let asked = 0;
  const p = await started(t, d, () => {
    asked += 1;
    return asked === 1
      ? HOME
      : { ...HOME, new: [{ address: '127.0.0.1', cidr: '127.0.0.1/32', internal: false }] };
  });
  p.routers([]);
  assert.equal(failed(await p.ask()), 'this_mac');
  assert.equal(asked, 2);
  await until(() => d.dials === 1, 'the dial');
  assert.equal(d.said, '');
});

test('house.near.refuses: a connection that has left through another interface gets no byte, and so no key', async (t) => {
  const d = await device(t);
  let isHome = false;
  const p = await started(
    t,
    d,
    () => HOME,
    (address, on) => isHome && fromHere(address, on),
  );
  p.routers([]);
  assert.equal(failed(await p.ask()), 'not_home');
  await until(() => d.dials === 1, 'the dial');
  isHome = true;
  assert.equal(failed(await p.ask()), 'answered 200');
  assert.equal(d.said.match(/hush/g)?.length, 1, 'only the second one had the key on it');
});

test('house.near.refuses: once its time is over a request is not dialled, and gets no byte when that comes during the dial', async (t) => {
  const d = await device(t);
  // As a Mac that sleeps: the time of day goes on, and no timer has run.
  let sleeps = (): void => undefined;
  const p = await started(
    t,
    d,
    () => HOME,
    (address, on) => {
      sleeps();
      return fromHere(address, on);
    },
  );
  p.routers([]);
  assert.equal(failed(await p.ask({ by: p.clock.now() })), 'no_answer');
  assert.equal(d.dials, 0);
  sleeps = () => p.clock.set(5_000);
  assert.equal(failed(await p.ask({ by: p.clock.now() + 5_000 })), 'no_answer');
  await until(() => d.dials === 1, 'the dial');
  assert.equal(d.said, '');
  sleeps = () => undefined;
  assert.equal(failed(await p.ask({ by: p.clock.now() + 5_000 })), 'answered 200');
});

test('house.near.seal: over TLS the certificate is looked at first, and whoever shows another one gets no byte of the request', async (t) => {
  const bridge = new FakeHue();
  bridge.keys.add('hush');
  t.after(bridge.off);
  const asks = async (cert: NonNullable<Send['cert']>): Promise<Answer> => {
    const p = await started(t, { port });
    p.routers([]);
    const headers = [['hue-application-key', 'hush']] as const;
    return p.ask({ path: '/clip/v2/resource/light', headers, cert });
  };
  let port = (await bridge.on()).port ?? 0;
  const first = await asks({ name: bridge.id, pin: null });
  assert.ok('status' in first && first.seal !== undefined, failed(first));
  assert.equal(first.status, 200);
  assert.equal(failed(await asks({ name: bridge.id.toUpperCase(), pin: first.seal })), 'answered 200');
  assert.equal(bridge.asked.length, 2);
  // It has the right print and another name, or the name and another print.
  assert.equal(failed(await asks({ name: 'ecb5fafffe000000', pin: first.seal })), 'stranger');
  assert.equal(failed(await asks({ name: bridge.id, pin: 'a'.repeat(64) })), 'stranger');
  await bridge.off();
  port = (await bridge.on()).port ?? 0;
  assert.equal(failed(await asks({ name: bridge.id, pin: first.seal })), 'stranger', 'after a reset');
  assert.equal(bridge.asked.length, 2, 'none of these was told anything');
  // What speaks no TLS there is no bridge.
  const plain = await device(t);
  port = plain.port;
  assert.equal(failed(await asks({ name: bridge.id, pin: null })), 'no_answer');
  assert.doesNotMatch(plain.said, /hush/);
});

test('house.near.answers: a redirect is not followed, and what is too large, packed or no HTTP is not given on', async (t) => {
  const [d, other] = [await device(t), await device(t)];
  const p = await started(t, d);
  p.routers([]);
  d.answer = `HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:${other.port}/\r\nContent-Length: 0\r\n\r\n`;
  assert.equal(failed(await p.ask()), 'redirect');
  assert.equal(other.dials, 0);
  const large = 'x'.repeat(256 * 1024 + 1);
  d.answer = `HTTP/1.1 200 OK\r\nContent-Length: ${large.length}\r\n\r\n${large}`;
  assert.equal(failed(await p.ask()), 'too_large');
  d.answer = `HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n${large.length.toString(16)}\r\n${large}\r\n0\r\n\r\n`;
  assert.equal(failed(await p.ask()), 'too_large', 'also without its length');
  d.answer = 'HTTP/1.1 200 OK\r\nContent-Encoding: gzip\r\nContent-Length: 1\r\n\r\nx';
  assert.equal(failed(await p.ask()), 'not_http');
  d.answer = 'SSH-2.0-lamp\r\n';
  assert.equal(failed(await p.ask()), 'not_http');
  d.answer = 'HTTP/1.1 700 What\r\nContent-Length: 0\r\n\r\n';
  assert.equal(failed(await p.ask()), 'not_http', 'a number that HTTP does not have');
  // It would speak something else from now on. Nobody waits for that until the time is over.
  d.answer = 'HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: lamp\r\n\r\n';
  assert.equal(failed(await p.ask()), 'not_http');
  d.answer = `HTTP/1.1 200 OK\r\nContent-Type: ${'x'.repeat(5_000)}\r\nContent-Length: 0\r\n\r\n`;
  const long = await p.ask();
  assert.equal('type' in long ? long.type.length : 0, LONGEST_TYPE);
  d.answer = 'HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n';
  assert.equal(failed(await p.ask()), 'answered 200', 'the next one works again');
});

test('house.near.answers: a device that says nothing, or half of it, is given up after ten seconds', async (t) => {
  const d = await device(t);
  const p = await started(t, d);
  p.routers([]);
  for (const answer of [null, 'HTTP/1.1 200 OK\r\nContent-Length: 9\r\n\r\nhalf']) {
    d.answer = answer;
    const before = d.said.length;
    const a = p.ask();
    await until(() => d.said.length > before, 'the request');
    await p.clock.advance(9_999);
    assert.equal(p.clock.waiting, 1);
    await p.clock.advance(1);
    assert.equal(failed(await a), 'no_answer');
  }
  // A question has less, so that there is time for a second one.
  const before = d.said.length;
  const short = p.ask({ ms: 3_000 });
  await until(() => d.said.length > before, 'the short one');
  await p.clock.advance(3_000);
  assert.equal(failed(await short), 'no_answer');
});

test('house.near.order: a second request waits for the first, and no log holds a key or an address', async (t) => {
  const d = await device(t);
  const p = await started(t, d);
  p.routers([]);
  d.answer = null;
  const [one, two] = [p.ask({ path: '/one' }), p.ask({ path: '/two' })];
  await until(() => d.said.includes('/one'), 'the first');
  assert.equal(d.dials, 1);
  d.answer = 'HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n';
  await p.clock.advance(10_000);
  assert.deepEqual([failed(await one), failed(await two)], ['no_answer', 'answered 200']);
  p.write('{"x-key":hush');
  p.write(JSON.stringify({ id: 9, op: 'send', headers: [['host', 'hush']], address: '192.0.2.77' }));
  await until(() => p.logged.length === 2, 'both refusals');
  assert.doesNotMatch(p.logged.join('\n'), /hush|192\.0\.2/);
});
