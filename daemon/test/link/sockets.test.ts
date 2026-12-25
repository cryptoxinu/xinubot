import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { request } from 'node:http';
import { type Server, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import { type TestContext, test } from 'node:test';
import { NOT_OPEN, TOO_LONG, waysIn } from '../../src/gateway/link.ts';
import type { Door, Listener } from '../../src/gateway/ports.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { fakeGateway } from '../support/fake-gateway.ts';
import { HOST_LINK } from '../support/link-way.ts';
import { onEnd } from '../support/on-end.ts';
import { until } from '../support/scripted-client.ts';
import { codeIs } from '../support/temp-store.ts';

const runFolder = (t: TestContext): string => {
  const run = mkdtempSync(join(tmpdir(), 'xinu-run-'));
  onEnd(t, () => rmSync(run, { recursive: true, force: true }));
  return run;
};
const listen = (path: string): Promise<Server> =>
  new Promise((resolve) => {
    const server = createServer().listen(path, () => resolve(server));
  });
const opened = async (
  t: TestContext,
  l: Listener,
  failed: (e: Error) => void = (e) => assert.fail(e),
): Promise<{ c: Duplex; from: Door | undefined }[]> => {
  const came: { c: Duplex; from: Door | undefined }[] = [];
  await l.open((c, from) => came.push({ c, from }), failed);
  onEnd(t, () => {
    for (const { c } of came) c.destroy();
    l.close();
  });
  return came;
};

test('link.sockets: the socket is for the owner alone, also in the place of one that a crash left', async (t) => {
  const run = runFolder(t);
  const path = join(run, 'gateway.sock');
  const old = await listen(path);
  chmodSync(path, 0o777);
  const left = lstatSync(path).ino;
  const l = waysIn({ run, address: null });
  await opened(t, l);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.notEqual(lstatSync(path).ino, left);
  assert.deepEqual([l.address, l.port, l.names], [null, 0, []], 'no port is open');
  old.close();
});

test('link.sockets: what is no socket stays and is no end, and once it is gone the way opens by itself', async (t) => {
  const run = runFolder(t);
  const path = join(run, 'gateway.sock');
  writeFileSync(path, 'mine');
  const clock = new FakeClock();
  const l = waysIn({ run, address: { port: 0 }, clock });
  const [failures, faults]: [Error[], unknown[]] = [[], []];
  l.watch?.(() => faults.push(l.fault));
  await opened(t, l, (e) => failures.push(e));
  assert.ok(l.port > 0, 'the port of this Mac is open all the same');
  await clock.advance(60_000);
  assert.deepEqual([l.fault, faults, failures.length], [NOT_OPEN, [NOT_OPEN], 1], 'said once');
  assert.ok(codeIs('conflict')(failures[0]));
  assert.ok(statSync(path).isFile());
  rmSync(path);
  await clock.advance(60_000);
  await until(() => l.fault === null, 'the way');
  assert.ok(statSync(path).isSocket());
  assert.deepEqual(faults, [NOT_OPEN, null]);
});

test('link.sockets: a path that is too long is said, and not tried again', async (t) => {
  const deep = join(runFolder(t), 'x'.repeat(100));
  mkdirSync(deep);
  const clock = new FakeClock();
  const l = waysIn({ run: deep, address: null, clock });
  const failures: Error[] = [];
  await opened(t, l, (e) => failures.push(e));
  await clock.advance(180_000);
  assert.deepEqual([l.fault, failures.length], [TOO_LONG, 1]);
  assert.ok(codeIs('invalid_argument')(failures[0]));
  await assert.rejects(l.pairing?.(true) ?? Promise.resolve(), codeIs('invalid_argument'));
});

test('link.sockets: the door for a code is there while the code is, and each change is taken in turn', async (t) => {
  const run = runFolder(t);
  const path = join(run, 'pairing.sock');
  const l = waysIn({ run, address: null });
  await opened(t, l);
  assert.equal(existsSync(path), false);
  void l.pairing?.(true);
  await until(() => existsSync(path) && (statSync(path).mode & 0o777) === 0o600, 'the door');
  for (const open of [false, true, false, true, false]) void l.pairing?.(open);
  await until(() => !existsSync(path), 'the end of the door');
  for (const open of [true, false, true]) void l.pairing?.(open);
  await until(() => existsSync(path), 'the door again');
});

const nonce = Buffer.alloc(16, 3).toString('base64url');
/** The status that a stranger gets at this socket. */
const ask = (path: string, route: string, body: object, name = 'xinu'): Promise<number> =>
  new Promise((resolve, reject) => {
    const req = request(
      { socketPath: path, method: 'POST', path: `/v1${route}`, headers: { host: name } },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      },
    );
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });
const hello = (path: string, name?: string): Promise<number> =>
  ask(path, '/hello', { nonce, protocol: { min: 1, max: 1 } }, name);

test('link.sockets: the gateway answers there under its fixed name and no other', async (t) => {
  const run = runFolder(t);
  const g = await fakeGateway(t, { listener: waysIn({ run, address: { port: 0 } }) });
  const path = join(run, 'gateway.sock');
  assert.equal(await hello(path, 'xinu'), 200);
  assert.equal(await hello(path, `127.0.0.1:${g.port}`), 401);
  assert.equal(await hello(path, 'my-mac.example'), 401);
  await g.stop();
  assert.equal(existsSync(path), false);
});

// A phone whose Mac came back from a backup has only the key of the code, and asks for the proof before all else.
test('link.sockets: the door for a code leads to the greeting and to the proof of a restore', async (t) => {
  const run = runFolder(t);
  const g = await fakeGateway(t, { listener: waysIn({ run, address: { port: 0 } }) });
  const pairing = g.host.port('pairing');
  await pairing.reachable(pairing.begin(HOST_LINK).pairingId);
  const path = join(run, 'pairing.sock');
  assert.equal(await hello(path), 200);
  assert.equal(await ask(path, '/pair/successor', { nonce }), 200);
});
