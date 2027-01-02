import assert from 'node:assert/strict';
import { randomInt } from 'node:crypto';
import { once } from 'node:events';
import { type AddressInfo, Socket, connect, createServer } from 'node:net';
import { type TestContext, test } from 'node:test';
import { FIRST_OWN, LAST_OWN, TRY_MS, ownLine } from '../../src/web/egress/own-line.ts';
import { blockedPorts } from '../support/blocked-ports.ts';
import { until } from '../support/engine-start.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { listener } from '../support/fake-network.ts';

const free = (): AbortSignal => new AbortController().signal;
/** Gives these numbers first and then any, and notes each. */
function numbers(...first: number[]) {
  const given: number[] = [];
  const number = (): number => {
    const n = first.shift() ?? randomInt(FIRST_OWN, 32_000);
    given.push(n);
    return n;
  };
  return { given, number };
}
/** A port at which nobody listens. */
async function nobody(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}
/** The code of the failure and what failed. A connection that stands is closed, so that it does not keep the test. */
const failure = (line: Promise<Socket>): Promise<(string | undefined)[]> =>
  line.then(
    (s) => {
      s.destroy();
      return ['it stands'];
    },
    (e: unknown) => [(e as NodeJS.ErrnoException).code, (e as NodeJS.ErrnoException).syscall],
  );

test('line.own_numbers: each connection has a number of its own choice, so none hangs where those of the system do', async (t) => {
  const blocked = blockedPorts(t, (n) => n === null || n < FIRST_OWN || n > LAST_OWN);
  const server = await listener(t);
  const lines = await Promise.all(
    Array.from({ length: 40 }, () => ownLine('127.0.0.1', server.port, free())),
  );
  await until('all of them to come in', () => server.got() === 40);
  assert.equal(blocked.hung.length, 0);
  assert.ok(blocked.asked.length >= 40);
  for (const s of lines) s.destroy();
});

test('line.another_number: a try that hangs ends after a second, and the next has another number', async (t) => {
  const [n, clock, server] = [numbers(), new FakeClock(), await listener(t)];
  const { hung } = blockedPorts(t, (x) => x === n.given[0]);
  const line = ownLine('127.0.0.1', server.port, free(), { clock, number: n.number });
  await clock.advance(TRY_MS - 1);
  assert.deepEqual([n.given.length, server.got()], [1, 0]);
  await clock.advance(1);
  const s = await line;
  assert.ok(n.given.length > 1 && s.localPort === n.given.at(-1));
  assert.deepEqual([hung.length, hung[0]?.destroyed, clock.waiting], [1, true, 0]);
  s.end('one');
  const [echo] = (await once(s, 'data')) as [Buffer];
  assert.deepEqual([String(echo), server.got()], ['one', 1]);
});

test('line.gives_up: after four tries it says what the system says of a connection that never came about', async (t) => {
  const { hung } = blockedPorts(t, () => true);
  const [n, clock] = [numbers(), new FakeClock()];
  const end = failure(ownLine('127.0.0.1', 80, free(), { clock, number: n.number }));
  await clock.advance(4 * TRY_MS);
  assert.deepEqual(await end, ['ETIMEDOUT', 'connect']);
  assert.deepEqual([new Set(n.given).size, clock.waiting], [4, 0]);
  assert.ok(hung.length === 4 && hung.every((s) => s.destroyed));
});

test('line.taken_number: one that another program has is passed over', async (t) => {
  const [server, other] = [await listener(t), await listener(t)];
  const n = numbers(other.port);
  const s = await ownLine('127.0.0.1', server.port, free(), { number: n.number });
  assert.ok(n.given.length > 1 && s.localPort === n.given.at(-1));
  s.destroy();
});

test('line.used_number: one from which a connection to the same place ended just now is passed over', async (t) => {
  const server = await listener(t);
  const n = numbers();
  const refused = Object.assign(new Error('connect EADDRNOTAVAIL'), { code: 'EADDRNOTAVAIL' });
  const s = await ownLine('127.0.0.1', server.port, free(), {
    number: n.number,
    open: (o) => (n.given.length === 1 ? new Socket().destroy(refused) : connect(o)),
  });
  assert.ok(n.given.length > 1 && s.localPort === n.given.at(-1));
  s.destroy();
});

test('line.nobody_there: a refusal ends it at once, and it never comes up with itself', async (t) => {
  const port = await nobody();
  const blocked = blockedPorts(t);
  const n = numbers(port);
  assert.equal((await failure(ownLine('127.0.0.1', port, free(), { number: n.number })))[0], 'ECONNREFUSED');
  assert.deepEqual([blocked.asked, blocked.asked.includes(port)], [n.given.slice(1), false]);
});

test('line.localhost: the name stands for both addresses of this computer', async (t) => {
  const server = createServer((s) => s.end()).listen(0, '::1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const s = await ownLine('localhost', (server.address() as AddressInfo).port, free());
  assert.equal(s.remoteAddress, '::1');
  s.destroy();
  assert.equal((await failure(ownLine('localhost', await nobody(), free())))[0], 'ECONNREFUSED');
});

test('line.stopped: a stop ends a try, and a connection that stands', async (t: TestContext) => {
  const server = await listener(t);
  const { hung } = blockedPorts(t, (_, already) => already === 0);
  const clock = new FakeClock();
  const [first, second] = [new AbortController(), new AbortController()];
  const making = assert.rejects(ownLine('127.0.0.1', server.port, first.signal, { clock }), {
    name: 'AbortError',
  });
  first.abort();
  await making;
  assert.deepEqual([hung[0]?.destroyed, clock.waiting, server.got()], [true, 0, 0]);
  await assert.rejects(ownLine('127.0.0.1', server.port, first.signal), { name: 'AbortError' });
  const s = await ownLine('127.0.0.1', server.port, second.signal);
  const closed = new Promise((resolve) => s.once('close', resolve));
  second.abort();
  await closed;
});
