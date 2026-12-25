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
import { waysIn } from '../../src/gateway/link.ts';
import type { Door, Listener } from '../../src/gateway/ports.ts';
import { fakeGateway } from '../support/fake-gateway.ts';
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
const opened = async (t: TestContext, l: Listener): Promise<{ c: Duplex; from: Door | undefined }[]> => {
  const came: { c: Duplex; from: Door | undefined }[] = [];
  await l.open(
    (c, from) => came.push({ c, from }),
    (e) => assert.fail(e),
  );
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

test('link.sockets: what is no socket stays, and a path that is too long is said', async (t) => {
  const run = runFolder(t);
  writeFileSync(join(run, 'gateway.sock'), 'mine');
  const l = waysIn({ run, address: null });
  await assert.rejects(opened(t, l), codeIs('conflict'));
  assert.ok(existsSync(join(run, 'gateway.sock')));
  const deep = join(run, 'x'.repeat(100));
  mkdirSync(deep);
  await assert.rejects(opened(t, waysIn({ run: deep, address: null })), codeIs('invalid_argument'));
});

test('link.sockets: the door for a code is there while the code is, and each change is taken in turn', async (t) => {
  const run = runFolder(t);
  const path = join(run, 'pairing.sock');
  const l = waysIn({ run, address: null });
  await opened(t, l);
  assert.equal(existsSync(path), false);
  l.pairing?.(true);
  await until(() => existsSync(path) && (statSync(path).mode & 0o777) === 0o600, 'the door');
  for (const open of [false, true, false, true, false]) l.pairing?.(open);
  await until(() => !existsSync(path), 'the end of the door');
  for (const open of [true, false, true]) l.pairing?.(open);
  await until(() => existsSync(path), 'the door again');
});

const hello = (path: string, name: string): Promise<number> =>
  new Promise((resolve, reject) => {
    const body = JSON.stringify({
      nonce: Buffer.alloc(16, 3).toString('base64url'),
      protocol: { min: 1, max: 1 },
    });
    const req = request(
      { socketPath: path, method: 'POST', path: '/v1/hello', headers: { host: name } },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      },
    );
    req.on('error', reject);
    req.end(body);
  });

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
