import assert from 'node:assert/strict';
import { once } from 'node:events';
import { type Socket, connect, createServer } from 'node:net';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { systemClock } from '../../src/clock.ts';
import { LOOPBACK_PORTS } from '../../src/connections/oauth.ts';
import type { LogFields } from '../../src/log.ts';
import { Dialer } from '../../src/web/egress/dialer.ts';
import { HeldPorts, LOOK_AGAIN_MS } from '../../src/web/egress/held-ports.ts';
import { EgressLog } from '../../src/web/egress/log.ts';
import { ownLine } from '../../src/web/egress/own-line.ts';
import { Proxy } from '../../src/web/egress/proxy.ts';
import { type Blocked, blockedPorts } from '../support/blocked-ports.ts';
import { until } from '../support/engine-start.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { FakeNetwork, scratch } from '../support/fake-network.ts';
import { webLab } from '../support/web-lab.ts';

const HOST = '127.0.0.1';
/** Blocked in these tests: numbers that no Linux gives to anybody by itself. */
const [FROM, TO] = [61_003, 61_070];
const inside = (n: number | null): boolean => n !== null && n >= FROM && n <= TO;
const range = (from: number, to: number): number[] =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);

function held(t: TestContext, free: number[] = []) {
  const lines: { event: string; fields?: LogFields | undefined }[] = [];
  const time = { later: 0 };
  const ports = new HeldPorts({
    log: {
      info: (event, fields) => void lines.push({ event, fields }),
      error: (event, e) => void lines.push({ event, fields: { thrown: String(e) } }),
    },
    free,
    clock: { ...systemClock, elapsed: () => time.later },
  });
  t.after(() => ports.stop());
  return { ports, lines, time };
}

/** How much a caller hears at this port before it is shut out. Null: nobody listens there. */
async function heardAt(port: number, host = HOST): Promise<number | null> {
  let heard = 0;
  try {
    const s = await ownLine(host, port, new AbortController().signal);
    s.on('data', (d: Buffer) => (heard += d.length));
    await new Promise((resolve) => s.once('close', resolve));
  } catch (e) {
    const { code } = e as NodeJS.ErrnoException;
    if (code === 'ECONNREFUSED') return null;
    if (code !== 'ECONNRESET') throw e;
  }
  return heard;
}

/**
 * Somebody else's program, which leaves its number to the system. A Mac gives them in turn and passes over each that
 * somebody has.
 */
function program(blocked: Blocked, first: number) {
  let next = first;
  const has = async (n: number): Promise<boolean> => {
    const server = createServer().listen(n, HOST);
    const free = await once(server, 'listening').then(
      () => true,
      () => false,
    );
    if (free) await new Promise((resolve) => server.close(resolve));
    return !free;
  };
  return async (port: number): Promise<{ n: number; s: Socket; hangs: boolean }> => {
    while (await has(next)) next++;
    const n = next++;
    const s = connect({ host: HOST, port, localAddress: HOST, localPort: n });
    s.on('error', () => undefined);
    const hangs = blocked.hung.includes(s);
    if (!hangs) await once(s, 'connect');
    return { n, s, hangs };
  };
}

test('held.none_hangs: a program that leaves its number to the system reaches the proxy, whichever comes next', async (t) => {
  const blocked = blockedPorts(t, inside);
  const net = new FakeNetwork();
  const clock = new FakeClock();
  const log = new EgressLog({ path: join(scratch(t), 'egress.jsonl'), clock, room: () => undefined });
  const dialer = new Dialer({ net, clock, log, paused: () => false });
  const { ports } = held(t);
  const proxy = new Proxy({
    ...{ dialer, log, ports, newId: () => 'egr_1', paused: () => false, localEndpoint: () => null },
  });
  t.after(() => {
    proxy.stop();
    log.close();
  });
  const { port } = await proxy.issue({ client: 'child' });

  const another = program(blocked, FROM - 2);
  const got = [];
  for (let i = 0; i < 4; i++) got.push(await another(port));
  for (const { s } of got) t.after(() => s.destroy());
  assert.deepEqual(
    got.map(({ n, hangs }) => [n, hangs]),
    [FROM - 2, FROM - 1, TO + 1, TO + 2].map((n) => [n, false]),
  );
  // It is the proxy that answers, and to the first try.
  const last = got.at(-1)?.s as Socket;
  last.write('CONNECT good.example.com:443 HTTP/1.1\r\nHost: good.example.com:443\r\n\r\n');
  assert.match(String(await once(last, 'data')), /^HTTP\/1\.1 407 /);
  // What a program is kept from stays so when the last credential is gone, and ends with the way out.
  proxy.revoke('egr_1');
  assert.equal(await heardAt(FROM), 0);
  proxy.stop();
  assert.equal(await heardAt(FROM), null);
});

test('held.exactly: all numbers that hang are held, no other one, and nobody hears a byte there', async (t) => {
  let tries = 0;
  // The last one hangs once, by chance, just when all beside the range are tried.
  blockedPorts(t, (n) => inside(n) || (n === TO + 3 && ++tries === 1));
  const { ports, lines } = held(t, [FROM + 5]);
  await ports.ready();
  assert.equal(tries, 2);
  const around = range(FROM - 3, TO + 3);
  const heard = await Promise.all(around.map((n) => heardAt(n)));
  assert.deepEqual(
    around.filter((_, i) => heard[i] !== null),
    range(FROM, TO).filter((n) => n !== FROM + 5),
  );
  assert.ok(heard.every((bytes) => bytes === null || bytes === 0));
  assert.equal(await heardAt(FROM, '::1'), 0);
  assert.deepEqual(lines, [{ event: 'egress.ports', fields: { hang: TO - FROM, held: true } }]);
  ports.stop();
  assert.deepEqual(await Promise.all([FROM, TO].map((n) => heardAt(n))), [null, null]);
});

test('held.later: nothing is held without a block, one try that hangs is none, and a later look finds a new one', async (t) => {
  const now = { blocked: false };
  const chance = 49_152 + 32 * 400;
  let tries = 0;
  const seen = blockedPorts(t, (n) => (now.blocked ? inside(n) : n === chance && ++tries === 1));
  const { ports, lines, time } = held(t);
  await ports.ready();
  assert.equal(tries, 2);
  assert.deepEqual(lines, []);
  assert.deepEqual(await Promise.all([chance, FROM].map((n) => heardAt(n))), [null, null]);

  now.blocked = true;
  const asked = seen.asked.length;
  time.later = LOOK_AGAIN_MS - 1;
  await ports.ready();
  assert.equal(seen.asked.length, asked);
  time.later = LOOK_AGAIN_MS;
  // Nobody waits for this one.
  await ports.ready();
  assert.deepEqual(lines, []);
  await until('the numbers are held', () => lines.length > 0);
  assert.deepEqual(lines, [{ event: 'egress.ports', fields: { hang: TO - FROM + 1, held: true } }]);
  assert.deepEqual(await Promise.all([FROM - 1, FROM, TO].map((n) => heardAt(n))), [null, 0, 0]);
});

test('held.not_all: where every connection hangs, nothing is held', async (t) => {
  blockedPorts(t, (n) => n !== null && n >= 49_152);
  const { ports, lines } = held(t);
  await ports.ready();
  assert.deepEqual(lines, [{ event: 'egress.ports', fields: { hang: 16_384, held: false } }]);
  assert.deepEqual(await Promise.all([FROM, TO].map((n) => heardAt(n))), [null, null]);
});

test('held.stopped: a look ends with the way out and holds nothing after it', async (t) => {
  const blocked = blockedPorts(t, inside);
  const { ports, lines } = held(t);
  const first = ports.ready();
  await until('something hangs', () => blocked.hung.length > 0);
  ports.stop();
  await first;
  assert.ok(blocked.hung.every((s) => s.destroyed));
  await ports.ready();
  assert.deepEqual(lines, []);
  assert.deepEqual(await Promise.all([FROM, TO].map((n) => heardAt(n))), [null, null]);
});

test('held.daemon: the way out of the daemon does it, and leaves the ports of a sign-in free', async (t) => {
  const signIn = LOOPBACK_PORTS.at(-1) ?? 0;
  blockedPorts(t, (n) => inside(n) || (n !== null && Math.abs(n - signIn) <= 20));
  const x = await webLab(t);
  await x.p.port('egressProxy').issue({ client: 'child' });
  assert.deepEqual(await Promise.all([FROM, TO, signIn].map((n) => heardAt(n))), [0, 0, null]);
});
