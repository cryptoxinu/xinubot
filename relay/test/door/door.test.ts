import assert from 'node:assert/strict';
import { type KeyObject, generateKeyPairSync, sign } from 'node:crypto';
import { type IncomingHttpHeaders, type Server, createServer } from 'node:http';
import { type AddressInfo, connect } from 'node:net';
import { after, before, test } from 'node:test';
import { openCheck, openDoor } from '../../src/door.ts';
import { Admission, LIST_PREFIX } from '../../src/keys.ts';
import { publicUrl, relayConfig } from '../../src/main.ts';

const RELAY = 'https://relay.example/';
const PHONE = 'ab'.repeat(32);
const pair: { publicKey: KeyObject; privateKey: KeyObject } = generateKeyPairSync('ed25519');
const HOST = pair.publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex');
const admission = new Admission({ hosts: [HOST], relay: RELAY });

const portOf = (s: Server): number => (s.address() as AddressInfo).port;
/** Stands in for the stock relay: answers its probes, and echoes after an upgrade. */
const relay = createServer((req, res) => res.end(`relay ${req.url}`));
let seen: IncomingHttpHeaders = {};
relay.on('upgrade', (req, socket) => {
  seen = req.headers;
  socket.write('HTTP/1.1 101 Switching Protocols\r\n\r\n');
  socket.pipe(socket);
});

let door: Server;
let check: Server;
before(async () => {
  await new Promise<void>((r) => relay.listen(0, '127.0.0.1', r));
  door = await openDoor({ admission, port: 0, relayPort: portOf(relay) });
  check = await openCheck(admission, 0);
});
after(() => {
  for (const s of [door, check, relay]) {
    s.close();
    s.closeAllConnections();
  }
});

const at = (s: Server, path: string): string => `http://127.0.0.1:${portOf(s)}${path}`;
const asks = async (key: string): Promise<string> =>
  (await fetch(at(check, '/'), { method: 'POST', headers: { 'x-iroh-endpoint-id': key } })).text();

async function push(keys: string[], secret = pair.privateKey): Promise<number> {
  const body = Buffer.from(JSON.stringify({ v: 1, kind: 'relay_keys', relay: RELAY, at: Date.now(), keys }));
  const signature = sign(null, Buffer.concat([Buffer.from(LIST_PREFIX), body]), secret).toString('base64');
  const headers = { 'x-xinu-host': HOST, 'x-xinu-signature': signature };
  return (await fetch(at(door, '/keys'), { method: 'POST', headers, body })).status;
}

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
  assert.equal(await push([PHONE]), 204);
  assert.equal(await asks(PHONE), 'true');
});

test('only the probes and the health check go through, everything else is not there', async () => {
  for (const path of ['/healthz', '/ping', '/generate_204']) {
    assert.equal(await (await fetch(at(door, path))).text(), `relay ${path}`);
  }
  for (const path of ['/', '/metrics', '/keys', '/relay', '/healthz/x']) {
    assert.equal((await fetch(at(door, path))).status, 404, path);
  }
});

test('a body that is too large is refused', async () => {
  assert.equal((await fetch(at(door, '/keys'), { method: 'POST', body: 'x'.repeat(20_000) })).status, 403);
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
