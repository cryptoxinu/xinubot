import assert from 'node:assert/strict';
import { type KeyObject, generateKeyPairSync, sign } from 'node:crypto';
import { type IncomingHttpHeaders, type Server, createServer } from 'node:http';
import { type AddressInfo, connect } from 'node:net';
import type { Duplex } from 'node:stream';
import { after, before, beforeEach, test } from 'node:test';
import { MAX_UNPROVEN_EACH, openCheck, openDoor } from '../../src/door.ts';
import { Admission, LIST_PREFIX } from '../../src/keys.ts';
import { publicUrl, relayConfig } from '../../src/main.ts';
import { Meter } from '../../src/meter.ts';
import { EACH, Strangers } from '../../src/strangers.ts';

const RELAY = 'https://relay.example/';
const PHONE = 'ab'.repeat(32);
const pair: { publicKey: KeyObject; privateKey: KeyObject } = generateKeyPairSync('ed25519');
const HOST = pair.publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex');
const admission = new Admission({ hosts: [HOST], relay: RELAY });

const LIMIT = 1_000_000;
const meter = new Meter({ limit: LIMIT });
const PROOF_MS = 300;
/** The relay's word that the key may use it, as a frame. */
const ADMITTED = Buffer.from([0x82, 1, 2]);

const portOf = (s: Server): number => (s.address() as AddressInfo).port;
/** Stands in for the stock relay: answers its probes, and echoes after an upgrade. */
const relay = createServer((req, res) => res.end(`relay ${req.url}`));
let seen: IncomingHttpHeaders = {};
relay.on('upgrade', (req, socket) => {
  seen = req.headers;
  socket.write('HTTP/1.1 101 Switching Protocols\r\n\r\n');
  if (req.headers['sec-websocket-key'] === 'silent') return;
  socket.write(ADMITTED);
  socket.pipe(socket);
});

let door: Server;
let check: Server;
before(async () => {
  await new Promise<void>((r) => relay.listen(0, '127.0.0.1', r));
  door = await openDoor({
    admission,
    meter,
    strangers: new Strangers(),
    port: 0,
    relayPort: portOf(relay),
    proofMs: PROOF_MS,
  });
  check = await openCheck(admission, 0);
});
after(() => {
  for (const s of [door, check, relay]) {
    s.close();
    s.closeAllConnections();
  }
});

const url = (s: Server, path: string): string => `http://127.0.0.1:${portOf(s)}${path}`;
const asks = async (key: string): Promise<string> =>
  (await fetch(url(check, '/'), { method: 'POST', headers: { 'x-iroh-endpoint-id': key } })).text();

/** Each test calls from an address of its own, as the platform's front names it. */
let caller = '';
let callers = 0;
beforeEach(() => void (caller = `192.0.2.${++callers}`));
let lists = 0;

async function send(keys: string[], secret = pair.privateKey, over: object = {}): Promise<Response> {
  // No two lists have the same time.
  const at = Date.now() + ++lists;
  const body = Buffer.from(JSON.stringify({ v: 1, kind: 'relay_keys', relay: RELAY, at, keys, ...over }));
  const signature = sign(null, Buffer.concat([Buffer.from(LIST_PREFIX), body]), secret).toString('base64');
  const headers = { 'x-xinu-host': HOST, 'x-xinu-signature': signature, 'x-real-ip': caller };
  return fetch(url(door, '/keys'), { method: 'POST', headers, body });
}
const push = async (keys: string[], secret = pair.privateKey): Promise<number> =>
  (await send(keys, secret)).status;
const get = (path: string): Promise<Response> => fetch(url(door, path), { headers: { 'x-real-ip': caller } });

/** Sends the head as it is written here and returns what comes back until `until` is in it or the end. */
function raw(head: string, then: string, until: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const s = connect(portOf(door), '127.0.0.1', () => s.write(head));
    let got = '';
    s.on('data', (d) => {
      got += d.toString();
      if (got.includes('101 ') && then !== '') {
        s.write(then);
        then = '';
      }
      if (got.includes(until)) s.destroy();
    });
    s.on('close', () => resolve(got));
    s.on('error', reject);
  });
}

test('the relay hears "true" for the host, and for a phone only after the host has listed it', async () => {
  assert.equal(await asks(HOST), 'true');
  assert.equal(await asks(PHONE), 'false');
  assert.equal(await push([PHONE], generateKeyPairSync('ed25519').privateKey), 403);
  assert.equal(await asks(PHONE), 'false');
  assert.equal(await push([PHONE]), 200);
  assert.equal(await asks(PHONE), 'true');
});

test('only the probes and the health check go through, everything else is not there', async () => {
  for (const path of ['/healthz', '/ping', '/generate_204']) {
    assert.equal(await (await get(path)).text(), `relay ${path}`);
  }
  for (const path of ['/', '/metrics', '/keys', '/relay', '/healthz/x']) {
    assert.equal((await get(path)).status, 404, path);
  }
});

test('a body that is too large is refused', async () => {
  assert.equal((await fetch(url(door, '/keys'), { method: 'POST', body: 'x'.repeat(20_000) })).status, 403);
});

test('an upgrade reaches the relay without the address of the caller', async () => {
  const head =
    'GET /relay HTTP/1.1\r\nHost: relay.example\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n' +
    'X-Forwarded-For: 192.0.2.7\r\nX-Real-IP: 192.0.2.7\r\nForwarded: for=192.0.2.7\r\nCF-Connecting-IP: 192.0.2.7\r\n\r\n';
  assert.match(await raw(head, 'hello', 'hello'), /101 .*hello/s);
  assert.equal(seen.host, 'relay.example');
  assert.equal(JSON.stringify(seen).includes('192.0.2.7'), false);
});

test('an upgrade on another path is refused', async () => {
  const head =
    'GET /other HTTP/1.1\r\nHost: relay.example\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n';
  assert.match(await raw(head, '', '\r\n\r\n'), /^HTTP\/1\.1 404/);
});

test('the relay listens on loopback, asks us about each key and keeps no figures', () => {
  const text = relayConfig(RELAY);
  assert.match(text, /^http_bind_addr = "127\.0\.0\.1:\d+"$/m);
  assert.match(text, /^access\.http\.url = "http:\/\/127\.0\.0\.1:\d+\/"$/m);
  assert.match(text, /^enable_metrics = false$/m);
  assert.match(text, /^min_protocol_version = "iroh-relay-v3"$/m);
});

test('the public address comes from our setting, else from the platform, and must be a bare name', () => {
  assert.equal(publicUrl({ RAILWAY_PUBLIC_DOMAIN: 'relay.example' }), RELAY);
  assert.equal(
    publicUrl({ RELAY_URL: 'https://own.example', RAILWAY_PUBLIC_DOMAIN: 'relay.example' }),
    'https://own.example/',
  );
  assert.throws(() => publicUrl({}));
  assert.throws(() => publicUrl({ RELAY_URL: 'https://own.example/path' }), /RELAY_URL/);
});

/** An open connection to the door, as a device has one. `silent`: the relay never says whether its key is known. */
function line(
  from = caller,
  isSilent = false,
): Promise<{ socket: Duplex; closed: Promise<void>; got: () => number }> {
  return new Promise((resolve) => {
    const socket = connect(portOf(door), '127.0.0.1');
    let got = 0;
    const closed = new Promise<void>((r) => socket.on('close', () => r()));
    // An end without an answer may come as a reset.
    socket.on('error', () => undefined);
    socket.on('data', (d) => {
      got += d.length;
      resolve({ socket, closed, got: () => got });
    });
    void closed.then(() => resolve({ socket, closed, got: () => got }));
    socket.write(
      `GET /relay HTTP/1.1\r\nHost: relay.example\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n` +
        `X-Real-IP: ${from}\r\nSec-WebSocket-Key: ${isSilent ? 'silent' : 'x'}\r\n\r\n`,
    );
  });
}

test('a caller who does not prove its key is ended, and holds few places until then', async () => {
  const before = performance.now();
  const open = await Promise.all(Array.from({ length: MAX_UNPROVEN_EACH }, () => line(caller, true)));
  assert.equal((await line(caller, true)).got(), 0, 'one more from there is ended without a byte');
  const other = await line('192.0.2.250');
  assert.ok(other.got() > 0, 'somebody else still comes in');
  await Promise.all(open.map((o) => o.closed));
  assert.ok(performance.now() - before >= PROOF_MS * 0.9);
  assert.equal(other.socket.destroyed, false, 'one that is proven stays');
  other.socket.destroy();
});

test('whoever asks too often gets no answer at all', async () => {
  const asked = await Promise.allSettled(Array.from({ length: EACH.burst * 2 }, () => get('/healthz')));
  const answered = asked.filter((a) => a.status === 'fulfilled').length;
  assert.ok(answered >= EACH.burst && answered < EACH.burst + 5, `${answered} answers`);
});

test('what goes out is counted and told to the host, and at the limit every line ends', async () => {
  assert.equal(await (await send([PHONE], pair.privateKey, { used: { month: 'x', bytes: 1 } })).text(), '');
  const { socket, closed, got } = await line();
  const before = JSON.parse(await (await send([PHONE])).text()) as { bytes: number; limit: number };
  assert.equal(before.limit, LIMIT);
  socket.write(Buffer.alloc(200_000));
  while (got() < 200_000) await new Promise((r) => setTimeout(r, 5));
  const { month, bytes } = JSON.parse(await (await send([PHONE])).text()) as { month: string; bytes: number };
  assert.ok(bytes - before.bytes >= 200_000 && bytes - before.bytes < 210_000, `${bytes - before.bytes}`);
  // After a restart the relay hears from the host what had gone out before.
  const last = await send([PHONE], pair.privateKey, { used: { month, bytes: LIMIT } });
  assert.equal((JSON.parse(await last.text()) as { bytes: number }).bytes, LIMIT);
  await closed;
  assert.equal((await line()).got(), 0, 'nobody comes in any more');
  assert.equal(await push([PHONE]), 200, 'and the host is still told why');
});
